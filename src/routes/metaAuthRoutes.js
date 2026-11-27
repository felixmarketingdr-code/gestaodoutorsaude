const express = require("express");
const crypto = require("crypto");
const axios = require("axios");

const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

// ======================================================
// CONFIGURAÇÕES GERAIS
// ======================================================

const GRAPH_VERSION =
  process.env.META_GRAPH_API_VERSION || "v27.0";

const GRAPH_URL =
  `https://graph.facebook.com/${GRAPH_VERSION}`;

const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET;

// ID da configuração de Login Unificado do Instagram.
const META_INSTAGRAM_CONFIG_ID =
  process.env.META_INSTAGRAM_CONFIG_ID ||
  process.env.META_LOGIN_CONFIG_ID;

const FRONTEND_URL = (
  process.env.FRONTEND_URL || "http://localhost:5173"
).replace(/\/+$/, "");

const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "pages_messaging",
].join(",");

// ======================================================
// AUTENTICAÇÃO FIREBASE
// ======================================================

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
      return res.status(401).json({
        sucesso: false,
        mensagem: "Sessão inválida ou expirada.",
      });
    });
}

// ======================================================
// IDENTIFICAÇÃO DA EMPRESA
// ======================================================

function obterEmpresaId(usuario) {
  return (
    usuario.empresaId ||
    usuario.tenantId ||
    usuario.uid
  );
}

// ======================================================
// URLS DE RETORNO
// ======================================================

function obterRedirectUri(tipo) {
  const variavel =
    tipo === "instagram"
      ? "META_INSTAGRAM_REDIRECT_URI"
      : "META_FACEBOOK_REDIRECT_URI";

  const valor = process.env[variavel];

  if (!valor) {
    throw new Error(
      `Configure ${variavel} no Render.`
    );
  }

  let url;

  try {
    url = new URL(valor);
  } catch {
    throw new Error(
      `${variavel} não contém uma URL válida.`
    );
  }

  if (
    url.protocol !== "https:" &&
    url.hostname !== "localhost"
  ) {
    throw new Error(
      `${variavel} precisa utilizar HTTPS.`
    );
  }

  return url.toString();
}

// ======================================================
// ESTADO OAUTH SEGURO E DE USO ÚNICO
// ======================================================

async function criarEstado(tipo, usuario) {
  if (!META_APP_SECRET) {
    throw new Error(
      "META_APP_SECRET não configurado no Render."
    );
  }

  const nonce = crypto.randomBytes(32).toString("hex");

  const dados = {
    tipo,
    usuarioId: usuario.uid,
    empresaId: obterEmpresaId(usuario),
    criadoEm: Date.now(),
    nonce,
  };

  const payload = Buffer.from(
    JSON.stringify(dados)
  ).toString("base64url");

  const assinatura = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(payload)
    .digest("hex");

  // Registro temporário para impedir reutilização do state.
  await db
    .collection("meta_oauth_states")
    .doc(nonce)
    .set({
      tipo,
      usuarioId: dados.usuarioId,
      empresaId: dados.empresaId,
      criadoEm: Timestamp.now(),
      expiraEm: Timestamp.fromMillis(
        Date.now() + 10 * 60 * 1000
      ),
    });

  return `${payload}.${assinatura}`;
}

async function validarEConsumirEstado(estado, tipoEsperado) {
  if (!estado || !META_APP_SECRET) {
    throw new Error("Estado OAuth inválido.");
  }

  const partes = String(estado).split(".");

  if (partes.length !== 2) {
    throw new Error("Estado OAuth inválido.");
  }

  const [payload, assinatura] = partes;

  const assinaturaEsperada = crypto
    .createHmac("sha256", META_APP_SECRET)
    .update(payload)
    .digest("hex");

  const recebido = Buffer.from(assinatura, "hex");
  const esperado = Buffer.from(
    assinaturaEsperada,
    "hex"
  );

  if (
    recebido.length !== esperado.length ||
    !crypto.timingSafeEqual(recebido, esperado)
  ) {
    throw new Error("Assinatura OAuth inválida.");
  }

  let dados;

  try {
    dados = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8")
    );
  } catch {
    throw new Error("Estado OAuth malformado.");
  }

  if (
    !dados.nonce ||
    !dados.usuarioId ||
    !dados.empresaId ||
    !dados.criadoEm ||
    dados.tipo !== tipoEsperado ||
    Date.now() - dados.criadoEm > 10 * 60 * 1000 ||
    Date.now() < dados.criadoEm - 60 * 1000
  ) {
    throw new Error(
      "Autorização expirada ou incompatível."
    );
  }

  const stateRef = db
    .collection("meta_oauth_states")
    .doc(dados.nonce);

  const stateSnapshot = await stateRef.get();

  if (!stateSnapshot.exists) {
    throw new Error(
      "Esta autorização já foi utilizada ou expirou."
    );
  }

  const stateData = stateSnapshot.data();

  if (
    stateData.tipo !== tipoEsperado ||
    stateData.usuarioId !== dados.usuarioId
  ) {
    throw new Error("Estado OAuth não corresponde à solicitação.");
  }

  // Consome o state: não pode ser usado novamente.
  await stateRef.delete();

  return dados;
}

// ======================================================
// SALVAR CANAL E TOKEN
// ======================================================

async function salvarIntegracao({
  tipo,
  id,
  nome,
  accessToken,
  pageId = null,
  instagramId = null,
  usuarioId,
  empresaId,
}) {
  if (!id || !accessToken || !usuarioId || !empresaId) {
    throw new Error(
      "Dados incompletos para salvar a integração."
    );
  }

  const tokenRef = db
    .collection("integracoes_meta_tokens")
    .doc(`${tipo}_${id}`);

  const canalRef = db
    .collection("atendimento_canais")
    .doc(`${tipo}_${id}`);

  const batch = db.batch();

  // Token armazenado somente no backend.
  batch.set(
    tokenRef,
    {
      tipo,
      id,
      accessToken,
      pageId,
      instagramId,
      conectadoPor: usuarioId,
      empresaId,
      atualizadoEm: Timestamp.now(),
    },
    { merge: true }
  );

  // Dados públicos do canal: nunca incluir token aqui.
  batch.set(
    canalRef,
    {
      tipo,
      nome,
      provider: "Meta",
      status: "conectado",
      ativo: true,
      metaId: id,
      pageId,
      instagramId,
      conectadoPor: usuarioId,
      empresaId,
      atualizadoEm: Timestamp.now(),
    },
    { merge: true }
  );

  await batch.commit();
}

// ======================================================
// INSTAGRAM - LOGIN UNIFICADO
// ======================================================

router.get(
  "/instagram/autorizar",
  autenticar,
  async (req, res) => {
    try {
      if (
        !META_APP_ID ||
        !META_APP_SECRET ||
        !META_INSTAGRAM_CONFIG_ID
      ) {
        return res.status(500).json({
          sucesso: false,
          mensagem:
            "Configure META_APP_ID, META_APP_SECRET e META_INSTAGRAM_CONFIG_ID (ou META_LOGIN_CONFIG_ID) no Render.",
        });
      }

      const redirectUri = obterRedirectUri("instagram");

      const state = await criarEstado(
        "instagram",
        req.usuario
      );

      // IMPORTANTE:
      // A autorização utiliza www.facebook.com,
      // não graph.facebook.com.
      const url = new URL(
        `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
      );

      url.searchParams.set("client_id", META_APP_ID);
      url.searchParams.set(
        "config_id",
        META_INSTAGRAM_CONFIG_ID
      );
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("override_default_response_type", "true");
      url.searchParams.set("state", state);

      return res.status(200).json({
        sucesso: true,
        urlAutorizacao: url.toString(),
      });
    } catch (error) {
      console.error(
        "[Meta Instagram] Erro ao iniciar login:",
        error.response?.data || error.message
      );

      return res.status(500).json({
        sucesso: false,
        mensagem:
          "Não foi possível iniciar a conexão com o Instagram.",
      });
    }
  }
);

// ======================================================
// INSTAGRAM - TROCAR CODE POR TOKEN
// ======================================================

async function trocarCodigoInstagram(code, redirectUri) {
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
      "A Meta não retornou o token do Instagram."
    );
  }

  return response.data.access_token;
}

// ======================================================
// INSTAGRAM - DESCOBRIR CONTAS AUTORIZADAS
// ======================================================

async function buscarContasInstagram(accessToken) {
  // Localiza as contas profissionais do Instagram
  // vinculadas às Páginas autorizadas.

  const response = await axios.get(
    `${GRAPH_URL}/me/accounts`,
    {
      params: {
        fields:
          "id,name,access_token,instagram_business_account{id,username}",
        limit: 100,
        access_token: accessToken,
      },
      timeout: 20000,
    }
  );

  const paginas = response.data?.data || [];

  return paginas
    .filter(
      (pagina) =>
        pagina.instagram_business_account?.id &&
        pagina.access_token
    )
    .map((pagina) => ({
      id: pagina.instagram_business_account.id,
      username:
        pagina.instagram_business_account.username || null,
      pageId: pagina.id,
      pageName: pagina.name || null,
      pageAccessToken: pagina.access_token,
    }));
}

// ======================================================
// INSTAGRAM - CALLBACK
// ======================================================

router.get(
  "/instagram/callback",
  async (req, res) => {
    try {
      if (req.query.error) {
        console.warn(
          "[Meta Instagram] Login recusado:",
          req.query.error_description || req.query.error
        );

        return res.redirect(
          `${FRONTEND_URL}/whatsapp/numeros?meta=instagram_erro`
        );
      }

      const { code, state } = req.query;

      if (!code || !state) {
        throw new Error(
          "Código ou state não recebido da Meta."
        );
      }

      const dados = await validarEConsumirEstado(
        state,
        "instagram"
      );

      const redirectUri = obterRedirectUri("instagram");

      const accessToken = await trocarCodigoInstagram(
        code,
        redirectUri
      );

      const contas = await buscarContasInstagram(
        accessToken
      );

      if (!contas.length) {
        throw new Error(
          "Nenhuma conta Instagram foi disponibilizada. Confira os ativos e as permissões da configuração de Login Unificado."
        );
      }

      let salvas = 0;

      for (const conta of contas) {
        if (!conta.id) continue;

        await salvarIntegracao({
          tipo: "instagram",
          id: conta.id,
          nome: conta.username
            ? `@${conta.username}`
            : "Instagram profissional",
          accessToken: conta.pageAccessToken,
          pageId: conta.pageId,
          instagramId: conta.id,
          usuarioId: dados.usuarioId,
          empresaId: dados.empresaId,
        });

        salvas++;
      }

      if (!salvas) {
        throw new Error(
          "Não foi possível identificar a conta Instagram autorizada."
        );
      }

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=instagram_conectado`
      );
    } catch (error) {
      console.error(
        "[Meta Instagram] Erro no callback:",
        error.response?.data || error.message
      );

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=instagram_erro`
      );
    }
  }
);

// ======================================================
// FACEBOOK - INICIAR LOGIN DO MESSENGER
// ======================================================

router.get(
  "/facebook/autorizar",
  autenticar,
  async (req, res) => {
    try {
      if (!META_APP_ID || !META_APP_SECRET) {
        return res.status(500).json({
          sucesso: false,
          mensagem:
            "Configure META_APP_ID e META_APP_SECRET no Render.",
        });
      }

      const redirectUri = obterRedirectUri("facebook");

      const state = await criarEstado(
        "facebook",
        req.usuario
      );

      const url = new URL(
        `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
      );

      url.searchParams.set("client_id", META_APP_ID);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", FACEBOOK_SCOPES);
      url.searchParams.set("state", state);

      return res.status(200).json({
        sucesso: true,
        urlAutorizacao: url.toString(),
      });
    } catch (error) {
      console.error(
        "[Meta Facebook] Erro ao iniciar login:",
        error.response?.data || error.message
      );

      return res.status(500).json({
        sucesso: false,
        mensagem:
          "Não foi possível iniciar a conexão com o Facebook.",
      });
    }
  }
);

// ======================================================
// FACEBOOK - TROCAR CODE POR TOKEN
// ======================================================

async function trocarCodigoFacebook(code, redirectUri) {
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
      "A Meta não retornou o token do Facebook."
    );
  }

  return response.data.access_token;
}

// ======================================================
// FACEBOOK - TOKEN DE LONGA DURAÇÃO
// ======================================================

async function obterTokenLongaDuracaoFacebook(tokenCurto) {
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
}

// ======================================================
// FACEBOOK - BUSCAR PÁGINAS
// ======================================================

async function buscarPaginasFacebook(accessToken) {
  const response = await axios.get(
    `${GRAPH_URL}/me/accounts`,
    {
      params: {
        fields: "id,name,access_token",
        limit: 100,
        access_token: accessToken,
      },
      timeout: 20000,
    }
  );

  return response.data?.data || [];
}

// ======================================================
// FACEBOOK - INSCREVER PÁGINA NOS WEBHOOKS
// ======================================================

async function inscreverPaginaWebhook(pageId, pageToken) {
  try {
    await axios.post(
      `${GRAPH_URL}/${pageId}/subscribed_apps`,
      null,
      {
        params: {
          subscribed_fields:
            "messages,messaging_postbacks",
          access_token: pageToken,
        },
        timeout: 20000,
      }
    );

    return true;
  } catch (error) {
    console.error(
      `[Meta Facebook] Falha ao inscrever Página ${pageId} nos Webhooks:`,
      error.response?.data || error.message
    );

    return false;
  }
}

// ======================================================
// FACEBOOK - CALLBACK
// ======================================================

router.get(
  "/facebook/callback",
  async (req, res) => {
    try {
      if (req.query.error) {
        console.warn(
          "[Meta Facebook] Login recusado:",
          req.query.error_description || req.query.error
        );

        return res.redirect(
          `${FRONTEND_URL}/whatsapp/numeros?meta=facebook_erro`
        );
      }

      const { code, state } = req.query;

      if (!code || !state) {
        throw new Error(
          "Código ou state não recebido da Meta."
        );
      }

      const dados = await validarEConsumirEstado(
        state,
        "facebook"
      );

      const redirectUri = obterRedirectUri("facebook");

      const tokenCurto = await trocarCodigoFacebook(
        code,
        redirectUri
      );

      const tokenUsuario =
        await obterTokenLongaDuracaoFacebook(tokenCurto);

      const paginas = await buscarPaginasFacebook(
        tokenUsuario
      );

      if (!paginas.length) {
        throw new Error(
          "Nenhuma Página foi encontrada. Verifique se a conta possui acesso a uma Página."
        );
      }

      let salvas = 0;

      for (const pagina of paginas) {
        if (!pagina.id || !pagina.access_token) {
          continue;
        }

        await salvarIntegracao({
          tipo: "facebook",
          id: pagina.id,
          nome: pagina.name || "Página do Facebook",
          accessToken: pagina.access_token,
          pageId: pagina.id,
          usuarioId: dados.usuarioId,
          empresaId: dados.empresaId,
        });

        await inscreverPaginaWebhook(
          pagina.id,
          pagina.access_token
        );

        salvas++;
      }

      if (!salvas) {
        throw new Error(
          "Não foi possível salvar nenhuma Página do Facebook."
        );
      }

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=facebook_conectado`
      );
    } catch (error) {
      console.error(
        "[Meta Facebook] Erro no callback:",
        error.response?.data || error.message
      );

      return res.redirect(
        `${FRONTEND_URL}/whatsapp/numeros?meta=facebook_erro`
      );
    }
  }
);

// ======================================================
// DESCONECTAR INSTAGRAM OU FACEBOOK
// ======================================================

async function desconectarMeta(tipo, req, res) {
  try {
    const id = String(req.params.id || "").trim();

    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
      return res.status(400).json({
        sucesso: false,
        mensagem: "Identificador inválido.",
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
    const empresaId = obterEmpresaId(req.usuario);

    const podeAdministrar =
      req.usuario.admin === true ||
      req.usuario.gestor === true;

    if (
      canal.empresaId &&
      canal.empresaId !== empresaId &&
      !podeAdministrar
    ) {
      return res.status(403).json({
        sucesso: false,
        mensagem:
          "Esta conta pertence a outra empresa.",
      });
    }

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
        "Conexão removida do Gestão Doutor Saúde. Para revogar completamente, remova também o aplicativo nas configurações da Meta.",
    });
  } catch (error) {
    console.error(
      `[Meta ${tipo}] Erro ao desconectar:`,
      error.message
    );

    return res.status(500).json({
      sucesso: false,
      mensagem: "Não foi possível desconectar a conta.",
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

// ======================================================
// EXPORTAÇÃO
// ======================================================

module.exports = router;