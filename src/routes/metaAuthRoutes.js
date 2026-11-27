
const express = require("express");
const crypto = require("crypto");
const axios = require("axios");

const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

const GRAPH_VERSION = process.env.META_GRAPH_API_VERSION || "v23.0";
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;

const FRONTEND_URL = (
  process.env.FRONTEND_URL || "http://localhost:5173"
).replace(/\/+$/, "");

const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET;

// Permissões solicitadas para páginas e Instagram profissional.
const META_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "pages_messaging",
  "instagram_basic",
  "instagram_manage_messages",
  "business_management",
].join(",");

// ========================================
// ESTADO OAUTH ASSINADO
// ========================================

function criarEstado(tipo, usuarioId) {
  const payload = Buffer.from(
    JSON.stringify({
      tipo,
      usuarioId,
      criadoEm: Date.now(),
      nonce: crypto.randomBytes(16).toString("hex"),
    })
  ).toString("base64url");

  const assinatura = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(payload)
    .digest("hex");

  return `${payload}.${assinatura}`;
}

function validarEstado(estado) {
  if (!estado || !META_APP_SECRET) {
    throw new Error("Estado OAuth inválido.");
  }

  const partes = estado.split(".");

  if (partes.length !== 2) {
    throw new Error("Estado OAuth inválido.");
  }

  const [payload, assinatura] = partes;

  const assinaturaEsperada = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(payload)
    .digest("hex");

  const recebido = Buffer.from(assinatura);
  const esperado = Buffer.from(assinaturaEsperada);

  if (
    recebido.length !== esperado.length ||
    !crypto.timingSafeEqual(recebido, esperado)
  ) {
    throw new Error("Assinatura do estado OAuth inválida.");
  }

  const dados = JSON.parse(
    Buffer.from(payload, "base64url").toString("utf8")
  );

  if (
    !dados.usuarioId ||
    !dados.criadoEm ||
    Date.now() - dados.criadoEm > 10 * 60 * 1000
  ) {
    throw new Error("Autorização expirada. Tente novamente.");
  }

  return dados;
}

// ========================================
// CONFIGURAÇÃO DAS REDIRECT URIS
// ========================================

function obterRedirectUri(tipo) {
  const variavel =
    tipo === "instagram"
      ? process.env.META_INSTAGRAM_REDIRECT_URI
      : process.env.META_FACEBOOK_REDIRECT_URI;

  if (!variavel) {
    throw new Error(
      `Configure META_${tipo.toUpperCase()}_REDIRECT_URI no Render.`
    );
  }

  return variavel;
}

// ========================================
// AUTENTICAÇÃO FIREBASE
// ========================================

async function autenticar(req, res, next) {
  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      sucesso: false,
      mensagem: "Usuário não autenticado.",
    });
  }

  try {
    const token = authorization.slice(7).trim();

    req.usuario = await require("firebase-admin/auth")
      .getAuth()
      .verifyIdToken(token);

    next();
  } catch (error) {
    return res.status(401).json({
      sucesso: false,
      mensagem: "Sessão inválida ou expirada.",
    });
  }
}

// ========================================
// INICIAR AUTORIZAÇÃO
// ========================================

function criarRotaAutorizacao(tipo) {
  return [
    autenticar,
    (req, res) => {
      try {
        if (!META_APP_ID || !META_APP_SECRET) {
          return res.status(500).json({
            sucesso: false,
            mensagem: "Aplicativo Meta não configurado no servidor.",
          });
        }

        const redirectUri = obterRedirectUri(tipo);
        const state = criarEstado(tipo, req.usuario.uid);

        const url = new URL(
          `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
        );

        url.searchParams.set("client_id", META_APP_ID);
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("state", state);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", META_SCOPES);

        return res.status(200).json({
          sucesso: true,
          urlAutorizacao: url.toString(),
        });
      } catch (error) {
        console.error(
          `[Meta ${tipo}] Erro ao iniciar autorização:`,
          error.message
        );

        return res.status(500).json({
          sucesso: false,
          mensagem: error.message,
        });
      }
    },
  ];
}

router.get(
  "/instagram/autorizar",
  ...criarRotaAutorizacao("instagram")
);

router.get(
  "/facebook/autorizar",
  ...criarRotaAutorizacao("facebook")
);

// ========================================
// TROCAR CODE POR ACCESS TOKEN
// ========================================

async function trocarCodigoPorToken(code, redirectUri) {
  const resposta = await axios.get(`${GRAPH_URL}/oauth/access_token`, {
    params: {
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      redirect_uri: redirectUri,
      code,
    },
    timeout: 20000,
  });

  return resposta.data.access_token;
}

// ========================================
// OBTER TOKEN DE LONGA DURAÇÃO
// ========================================

async function obterTokenLongaDuracao(tokenCurto) {
  try {
    const resposta = await axios.get(
      `${GRAPH_URL}/oauth/access_token`,
      {
        params: {
          grant_type: "fb_exchange_token",
          client_id: META_APP_ID,
          client_secret: META_APP_SECRET,
          fb_exchange_token: tokenCurto,
        },
        timeout: 20000,
      }
    );

    return resposta.data.access_token || tokenCurto;
  } catch (error) {
    console.warn(
      "[Meta] Não foi possível trocar para token de longa duração:",
      error.response?.data?.error?.message || error.message
    );

    return tokenCurto;
  }
}

// ========================================
// BUSCAR PÁGINAS E INSTAGRAMS VINCULADOS
// ========================================

async function buscarPaginas(tokenUsuario) {
  const resposta = await axios.get(`${GRAPH_URL}/me/accounts`, {
    params: {
      fields:
        "id,name,access_token,instagram_business_account{id,username}",
      access_token: tokenUsuario,
    },
    timeout: 20000,
  });

  return resposta.data.data || [];
}

// ========================================
// SALVAR INTEGRAÇÃO PRIVADA
// ========================================

async function salvarIntegracao({
  tipo,
  id,
  nome,
  pageId,
  pageAccessToken,
  instagramId,
  instagramUsername,
  usuarioId,
}) {
  const tokenRef = db
    .collection("integracoes_meta_tokens")
    .doc(`${tipo}_${id}`);

  const canalRef = db
    .collection("atendimento_canais")
    .doc(`${tipo}_${id}`);

  const batch = db.batch();

  // Tokens ficam em coleção privada.
  // Não colocar tokens em atendimento_canais.
  batch.set(
    tokenRef,
    {
      tipo,
      id,
      pageId: pageId || null,
      accessToken: pageAccessToken,
      instagramId: instagramId || null,
      conectadoPor: usuarioId,
      atualizadoEm: Timestamp.now(),
    },
    { merge: true }
  );

  // Documento público de identificação do canal.
  batch.set(
    canalRef,
    {
      tipo,
      nome,
      provider: "Meta",
      status: "conectado",
      ativo: true,
      metaId: id,
      pageId: pageId || null,
      conectadoPor: usuarioId,
      atualizadoEm: Timestamp.now(),
    },
    { merge: true }
  );

  await batch.commit();
}

// ========================================
// CALLBACK OAUTH
// ========================================

async function processarCallback(tipo, req, res) {
  try {
    if (req.query.error) {
      const descricao =
        req.query.error_description ||
        "A autorização foi cancelada.";

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_erro`
      );
    }

    const code = req.query.code;
    const state = req.query.state;

    if (!code || !state) {
      throw new Error("Código ou estado de autorização ausente.");
    }

    const dadosEstado = validarEstado(state);

    if (dadosEstado.tipo !== tipo) {
      throw new Error("Tipo de autorização incompatível.");
    }

    const redirectUri = obterRedirectUri(tipo);

    const tokenCurto = await trocarCodigoPorToken(
      code,
      redirectUri
    );

    const tokenUsuario = await obterTokenLongaDuracao(tokenCurto);

    const paginas = await buscarPaginas(tokenUsuario);

    if (!paginas.length) {
      throw new Error(
        "Nenhuma Página do Facebook foi encontrada. Verifique os acessos do usuário."
      );
    }

    let canaisSalvos = 0;

    for (const pagina of paginas) {
      if (!pagina.id || !pagina.access_token) {
        continue;
      }

      // Salvar Facebook Messenger.
      if (tipo === "facebook") {
        await salvarIntegracao({
          tipo: "facebook",
          id: pagina.id,
          nome: pagina.name || "Página do Facebook",
          pageId: pagina.id,
          pageAccessToken: pagina.access_token,
          usuarioId: dadosEstado.usuarioId,
        });

        canaisSalvos++;
      }

      // Instagram profissional vinculado à Página.
      const instagram = pagina.instagram_business_account;

      if (tipo === "instagram" && instagram?.id) {
        await salvarIntegracao({
          tipo: "instagram",
          id: instagram.id,
          nome:
            instagram.username ||
            "Instagram profissional",
          pageId: pagina.id,
          pageAccessToken: pagina.access_token,
          instagramId: instagram.id,
          instagramUsername: instagram.username || null,
          usuarioId: dadosEstado.usuarioId,
        });

        canaisSalvos++;
      }
    }

    if (!canaisSalvos) {
      throw new Error(
        tipo === "instagram"
          ? "Nenhuma conta profissional do Instagram vinculada às Páginas foi encontrada."
          : "Não foi possível salvar nenhuma Página do Facebook."
      );
    }

    return res.redirect(
      `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_conectado`
    );
  } catch (error) {
    console.error(
      `[Meta ${tipo}] Erro no callback:`,
      error.response?.data?.error?.message || error.message
    );

    return res.redirect(
      `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_erro`
    );
  }
}

router.get("/instagram/callback", (req, res) => {
  return processarCallback("instagram", req, res);
});

router.get("/facebook/callback", (req, res) => {
  return processarCallback("facebook", req, res);
});

// ========================================
// EXPORTAR
// ========================================

module.exports = router;
