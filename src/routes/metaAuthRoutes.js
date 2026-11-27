const express = require("express");
const crypto = require("crypto");
const axios = require("axios");
const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

const GRAPH_VERSION = process.env.META_GRAPH_API_VERSION || "v23.0";
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;
const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET;
const FRONTEND_URL = (
  process.env.FRONTEND_URL || "http://localhost:5173"
).replace(/\/+$/, "");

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
// AUTENTICAÇÃO FIREBASE
// ========================================

function autenticar(req, res, next) {
  const authorization = req.headers.authorization || "";

  if (!authorization.startsWith("Bearer ")) {
    return res.status(401).json({
      sucesso: false,
      mensagem: "Usuário não autenticado.",
    });
  }

  getAuth()
    .verifyIdToken(authorization.slice(7).trim())
    .then((decoded) => {
      req.usuario = decoded;
      next();
    })
    .catch(() => {
      res.status(401).json({
        sucesso: false,
        mensagem: "Sessão inválida ou expirada.",
      });
    });
}

// ========================================
// CONFIGURAR REDIRECT URI
// ========================================

function obterRedirectUri(tipo) {
  const key =
    tipo === "instagram"
      ? "META_INSTAGRAM_REDIRECT_URI"
      : "META_FACEBOOK_REDIRECT_URI";

  const value = process.env[key];

  if (!value) {
    const error = new Error(
      `Variável ${key} não configurada no Render.`
    );
    error.status = 500;
    throw error;
  }

  let parsed;

  try {
    parsed = new URL(value);
  } catch {
    const error = new Error(
      `${key} precisa ser uma URL HTTPS válida.`
    );
    error.status = 500;
    throw error;
  }

  if (
    parsed.protocol !== "https:" &&
    parsed.hostname !== "localhost"
  ) {
    const error = new Error(
      `${key} precisa usar HTTPS em produção.`
    );
    error.status = 500;
    throw error;
  }

  return parsed.toString();
}

// ========================================
// ESTADO OAUTH
// ========================================

function criarEstado(tipo, usuarioId) {
  if (!META_APP_SECRET) {
    throw new Error(
      "META_APP_SECRET não configurado no Render."
    );
  }

  const payload = Buffer.from(
    JSON.stringify({
      tipo,
      usuarioId,
      criadoEm: Date.now(),
      nonce: crypto.randomBytes(24).toString("hex"),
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

  const partes = String(estado).split(".");

  if (partes.length !== 2) {
    throw new Error("Estado OAuth inválido.");
  }

  const [payload, assinatura] = partes;

  const esperada = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(payload)
    .digest("hex");

  const recebidoBuffer = Buffer.from(assinatura, "hex");
  const esperadoBuffer = Buffer.from(esperada, "hex");

  if (
    recebidoBuffer.length !== esperadoBuffer.length ||
    !crypto.timingSafeEqual(
      recebidoBuffer,
      esperadoBuffer
    )
  ) {
    throw new Error(
      "Assinatura do estado OAuth inválida."
    );
  }

  let dados;

  try {
    dados = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
  } catch {
    throw new Error(
      "Conteúdo do estado OAuth inválido."
    );
  }

  if (
    !dados.usuarioId ||
    !dados.criadoEm ||
    Date.now() - dados.criadoEm > 10 * 60 * 1000 ||
    Date.now() < dados.criadoEm - 60 * 1000
  ) {
    throw new Error(
      "Autorização expirada. Tente novamente."
    );
  }

  return dados;
}

// ========================================
// INICIAR AUTORIZAÇÃO META
// ========================================

function criarRotaAutorizacao(tipo) {
  return [
    autenticar,

    (req, res) => {
      try {
        if (!META_APP_ID || !META_APP_SECRET) {
          return res.status(500).json({
            sucesso: false,
            mensagem:
              "Configure META_APP_ID e META_APP_SECRET nas variáveis do Render.",
          });
        }

        const redirectUri = obterRedirectUri(tipo);
        const state = criarEstado(
          tipo,
          req.usuario.uid
        );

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
          `[Meta ${tipo}] Falha ao iniciar OAuth:`,
          error.message
        );

        return res.status(error.status || 500).json({
          sucesso: false,
          mensagem:
            error.message ||
            "Não foi possível iniciar a autorização Meta.",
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
// TROCAR CÓDIGO POR TOKEN
// ========================================

async function trocarCodigoPorToken(code, redirectUri) {
  const response = await axios.get(
    `${GRAPH_URL}/oauth/access_token`,
    {
      params: {
        client_id: META_APP_ID,
        client_secret: META_APP_SECRET,
        redirect_uri: redirectUri,
        code,
      },
      timeout: 20000,
    }
  );

  if (!response.data?.access_token) {
    throw new Error(
      "A Meta não retornou um token de acesso."
    );
  }

  return response.data.access_token;
}

// ========================================
// TOKEN DE LONGA DURAÇÃO
// ========================================

async function obterTokenLongaDuracao(tokenCurto) {
  try {
    const response = await axios.get(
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

    return response.data?.access_token || tokenCurto;
  } catch (error) {
    console.warn(
      "[Meta] Não foi possível obter token de longa duração:",
      error.response?.data?.error?.message ||
        error.message
    );

    return tokenCurto;
  }
}

// ========================================
// BUSCAR PÁGINAS E INSTAGRAMS
// ========================================

async function buscarPaginas(tokenUsuario) {
  const response = await axios.get(
    `${GRAPH_URL}/me/accounts`,
    {
      params: {
        fields:
          "id,name,access_token,instagram_business_account{id,username}",
        access_token: tokenUsuario,
      },
      timeout: 20000,
    }
  );

  return response.data?.data || [];
}

// ========================================
// SALVAR INTEGRAÇÃO
// ========================================

async function salvarIntegracao({
  tipo,
  id,
  nome,
  pageId,
  pageAccessToken,
  instagramId,
  usuarioId,
}) {
  const tokenRef = db
    .collection("integracoes_meta_tokens")
    .doc(`${tipo}_${id}`);

  const canalRef = db
    .collection("atendimento_canais")
    .doc(`${tipo}_${id}`);

  const batch = db.batch();

  // Token privado: nunca armazenar na coleção pública de canais.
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
      console.warn(
        `[Meta ${tipo}] Autorização recusada:`,
        req.query.error_description || req.query.error
      );

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_erro`
      );
    }

    const code = req.query.code;
    const state = req.query.state;

    if (!code || !state) {
      throw new Error(
        "Código ou estado de autorização ausente."
      );
    }

    const stateData = validarEstado(state);

    if (stateData.tipo !== tipo) {
      throw new Error(
        "Tipo de autorização incompatível."
      );
    }

    const redirectUri = obterRedirectUri(tipo);

    const shortToken = await trocarCodigoPorToken(
      code,
      redirectUri
    );

    const userToken =
      await obterTokenLongaDuracao(shortToken);

    const pages = await buscarPaginas(userToken);

    if (!pages.length) {
      throw new Error(
        "Nenhuma Página do Facebook foi encontrada. Verifique se o usuário possui acesso a uma Página."
      );
    }

    let saved = 0;

    for (const page of pages) {
      if (!page.id || !page.access_token) {
        continue;
      }

      if (tipo === "facebook") {
        await salvarIntegracao({
          tipo: "facebook",
          id: page.id,
          nome: page.name || "Página do Facebook",
          pageId: page.id,
          pageAccessToken: page.access_token,
          usuarioId: stateData.usuarioId,
        });

        saved += 1;
      }

      const instagram = page.instagram_business_account;

      if (tipo === "instagram" && instagram?.id) {
        await salvarIntegracao({
          tipo: "instagram",
          id: instagram.id,
          nome:
            instagram.username ||
            "Instagram profissional",
          pageId: page.id,
          pageAccessToken: page.access_token,
          instagramId: instagram.id,
          usuarioId: stateData.usuarioId,
        });

        saved += 1;
      }
    }

    if (!saved) {
      throw new Error(
        tipo === "instagram"
          ? "Nenhuma conta profissional do Instagram vinculada às Páginas retornadas pela Meta foi encontrada."
          : "Não foi possível salvar nenhuma Página do Facebook."
      );
    }

    return res.redirect(
      `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_conectado`
    );
  } catch (error) {
    console.error(
      `[Meta ${tipo}] Erro no callback:`,
      error.response?.data?.error || error.message
    );

    return res.redirect(
      `${FRONTEND_URL}/whatsapp/numeros?meta=${tipo}_erro`
    );
  }
}

router.get(
  "/instagram/callback",
  (req, res) =>
    processarCallback("instagram", req, res)
);

router.get(
  "/facebook/callback",
  (req, res) =>
    processarCallback("facebook", req, res)
);

// ========================================
// DESCONECTAR INSTAGRAM E FACEBOOK
// ========================================

async function desconectarMeta(tipo, req, res) {
  try {
    const id = String(req.params.id || "").trim();

    if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Identificador de conta inválido.",
      });
    }

    const canalRef = db
      .collection("atendimento_canais")
      .doc(`${tipo}_${id}`);

    const tokenRef = db
      .collection("integracoes_meta_tokens")
      .doc(`${tipo}_${id}`);

    const snapshot = await canalRef.get();

    if (!snapshot.exists) {
      return res.status(404).json({
        sucesso: false,
        mensagem: "Conta não encontrada.",
      });
    }

    const canal = snapshot.data() || {};

    const podeAdministrar =
      req.usuario.admin === true ||
      req.usuario.gestor === true;

    if (
      canal.conectadoPor &&
      canal.conectadoPor !== req.usuario.uid &&
      !podeAdministrar
    ) {
      return res.status(403).json({
        sucesso: false,
        mensagem:
          "Você não tem permissão para desconectar esta conta.",
      });
    }

    const batch = db.batch();

    batch.delete(tokenRef);

    batch.set(
      canalRef,
      {
        status: "desconectado",
        ativo: false,
        desconectadoEm: Timestamp.now(),
        desconectadoPor: req.usuario.uid,
      },
      { merge: true }
    );

    await batch.commit();

    return res.status(200).json({
      sucesso: true,
      mensagem:
        "Vínculo removido do sistema. Para revogar totalmente o acesso, remova também o aplicativo nas configurações da conta Meta.",
    });
  } catch (error) {
    console.error(
      `[Meta ${tipo}] Erro ao desconectar:`,
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      mensagem:
        "Não foi possível desconectar a conta.",
    });
  }
}

router.delete(
  "/instagram/:id",
  autenticar,
  (req, res) =>
    desconectarMeta("instagram", req, res)
);

router.delete(
  "/facebook/:id",
  autenticar,
  (req, res) =>
    desconectarMeta("facebook", req, res)
);

module.exports = router;