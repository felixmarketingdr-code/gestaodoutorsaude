const express = require("express");
const crypto = require("crypto");
const axios = require("axios");
const { getAuth } = require("firebase-admin/auth");
const { db, Timestamp } = require("../config/firebaseAdmin");

const router = express.Router();

// ======================================================
// CONFIGURAÇÕES
// ======================================================

const GRAPH_VERSION = process.env.META_GRAPH_API_VERSION || "v27.0";
const GRAPH_URL = `https://graph.facebook.com/${GRAPH_VERSION}`;
const INSTAGRAM_GRAPH_URL = `https://graph.instagram.com/${GRAPH_VERSION}`;

const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET_FACEBOOK;

// IDs confirmados no Gerenciador de Negócios do Doutor de Todos.
// A autorização nunca deve cadastrar a primeira Página retornada pela Meta:
// somente os ativos abaixo são aceitos.
const META_BUSINESS_ID = process.env.META_BUSINESS_ID || "2873022919602848";
const META_TARGET_PAGE_ID = process.env.META_TARGET_PAGE_ID || "104687245201010";
const META_TARGET_INSTAGRAM_ID = process.env.META_TARGET_INSTAGRAM_ID || "484881474717572";
const META_INSTAGRAM_CONFIG_ID =
  process.env.META_INSTAGRAM_CONFIG_ID ||
  process.env.META_LOGIN_CONFIG_ID ||
  "1621191113050627";

const EMPRESA_ID =
  process.env.DOUTOR_SAUDE_EMPRESA_ID || "doutor-saude-familiar";

const FRONTEND_URL = (
  process.env.FRONTEND_URL || "http://localhost:5173"
).replace(/\/+$/, "");

const FACEBOOK_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_metadata",
  "pages_messaging",
  // Permissões do Instagram Messaging via Página vinculada (Graph API).
  "instagram_basic",
  "instagram_manage_messages",
].join(",");

const INSTAGRAM_SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
].join(",");

const HTTP_TIMEOUT = 25000;

// ======================================================
// HELPERS
// ======================================================

function erroMeta(error) {
  return (
    error?.response?.data?.error?.message ||
    error?.response?.data?.message ||
    error?.message ||
    "Erro desconhecido na integração Meta."
  );
}

function idSeguro(value) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(String(value || ""));
}

function montarUrlGraph(path) {
  return `${GRAPH_URL}/${String(path).replace(/^\/+/, "")}`;
}

async function graphGet(path, accessToken, params = {}) {
  const response = await axios.get(montarUrlGraph(path), {
    params: {
      ...params,
      access_token: accessToken,
    },
    timeout: HTTP_TIMEOUT,
  });

  return response.data;
}

async function graphPost(
  path,
  accessToken,
  body = {},
  params = {}
) {
  const response = await axios.post(
    montarUrlGraph(path),
    body,
    {
      params: {
        ...params,
        access_token: accessToken,
      },
      headers: {
        "Content-Type": "application/json",
      },
      timeout: HTTP_TIMEOUT,
    }
  );

  return response.data;
}

async function instagramGraphGet(path, accessToken, params = {}) {
  const response = await axios.get(
    `${INSTAGRAM_GRAPH_URL}/${String(path).replace(/^\/+/, "")}`,
    {
      params: { ...params, access_token: accessToken },
      timeout: HTTP_TIMEOUT,
    }
  );
  return response.data;
}

async function instagramGraphPost(path, accessToken, body = {}) {
  const response = await axios.post(
    `${INSTAGRAM_GRAPH_URL}/${String(path).replace(/^\/+/, "")}`,
    body,
    {
      params: { access_token: accessToken },
      headers: { "Content-Type": "application/json" },
      timeout: HTTP_TIMEOUT,
    }
  );
  return response.data;
}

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
      res.status(401).json({
        sucesso: false,
        mensagem: "Sessão inválida ou expirada.",
      });
    });
}

function obterEmpresaId(usuario) {
  if (!usuario?.uid) {
    throw new Error("Usuário autenticado não identificado.");
  }

  return EMPRESA_ID;
}

function podeAdministrar(usuario) {
  return (
    usuario?.admin === true ||
    usuario?.gestor === true ||
    usuario?.role === "admin" ||
    usuario?.role === "gestor"
  );
}

// ======================================================
// REDIRECT URI
// ======================================================

function obterRedirectUri(tipo) {
  const variavel =
    tipo === "instagram"
      ? "META_INSTAGRAM_REDIRECT_URI"
      : "META_FACEBOOK_REDIRECT_URI";

  const valor = process.env[variavel];

  if (!valor) {
    throw new Error(
      `Configure ${variavel} no ambiente do backend.`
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

function validarConfiguracaoBase() {
  if (!META_APP_ID || !META_APP_SECRET) {
    throw new Error(
      "Configure META_APP_ID e META_APP_SECRET_FACEBOOK no ambiente do backend."
    );
  }
}

function obterRetornoGestao(resultado) {
  return `${FRONTEND_URL}/whatsapp/numeros?meta=${encodeURIComponent(resultado)}`;
}

// ======================================================
// ESTADO OAUTH
// ======================================================

async function criarEstado(tipo, usuario) {
  validarConfiguracaoBase();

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

async function validarEConsumirEstado(
  estado,
  tipoEsperado
) {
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
    dados.tipo !== tipoEsperado ||
    !Number.isFinite(dados.criadoEm) ||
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

  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(stateRef);

    if (!snapshot.exists) {
      throw new Error(
        "Esta autorização já foi utilizada ou expirou."
      );
    }

    const stateData = snapshot.data() || {};

    if (
      stateData.tipo !== tipoEsperado ||
      stateData.usuarioId !== dados.usuarioId ||
      stateData.empresaId !== dados.empresaId
    ) {
      throw new Error(
        "Estado OAuth não corresponde à solicitação."
      );
    }

    transaction.delete(stateRef);
  });

  return dados;
}

// ======================================================
// SALVAR INTEGRAÇÃO NO FIRESTORE
// ======================================================

async function salvarIntegracao({
  tipo,
  id,
  nome,
  accessToken,
  pageId = null,
  pageAccessToken = null,
  instagramId = null,
  username = null,
  tokenTipo = "page_access_token",
  webhookMetodo = "page_subscribed_apps",
  webhookInscrito = false,
  webhookErro = null,
  usuarioId,
  empresaId,
}) {
  if (
    !id ||
    !accessToken ||
    !usuarioId ||
    !empresaId
  ) {
    throw new Error(
      "Dados incompletos para salvar a integração."
    );
  }

  const docId = `${tipo}_${id}`;

  const tokenRef = db
    .collection("integracoes_meta_tokens")
    .doc(docId);

  const canalRef = db
    .collection("atendimento_canais")
    .doc(docId);

  const agora = Timestamp.now();

  const tokenData = {
    id: docId,
    tipo,
    canal: tipo,
    metaId: String(id),
    accessToken,
    pageId: pageId ? String(pageId) : null,
    instagramId: instagramId
      ? String(instagramId)
      : null,
    username: username || null,
    tokenTipo,
    webhookMetodo,
    webhookInscrito: webhookInscrito === true,
    webhookErro: webhookErro || null,
    conectadoPor: usuarioId,
    empresaId,
    ativo: true,
    status: "conectado",
    atualizadoEm: agora,
  };

  if (pageAccessToken) {
    tokenData.pageAccessToken = pageAccessToken;
  }

  const canalData = {
    id: docId,
    tipo,
    canal: tipo,
    nome:
      nome ||
      (tipo === "instagram"
        ? "Instagram profissional"
        : "Página do Facebook"),
    username: username || null,
    provider: "Meta",
    plataforma: tipo,
    status: "conectado",
    ativo: true,
    metaId: String(id),
    metaContaId: String(id),
    pageId: pageId ? String(pageId) : null,
    instagramId: instagramId
      ? String(instagramId)
      : null,
    conectadoPor: usuarioId,
    empresaId,
    tokenTipo,
    webhookMetodo,
    webhookInscrito: webhookInscrito === true,
    webhookErro: webhookErro || null,
    atualizadoEm: agora,
  };

  const batch = db.batch();

  batch.set(tokenRef, tokenData, {
    merge: true,
  });

  batch.set(canalRef, canalData, {
    merge: true,
  });

  await batch.commit();

  return {
    docId,
    tokenRef,
    canalRef,
  };
}

// ======================================================
// ATUALIZAR ESTADO DA ASSINATURA DO WEBHOOK
// ======================================================

async function atualizarEstadoWebhook(tipo, id, dados = {}) {
  const docId = `${tipo}_${id}`;
  const atualizadoEm = Timestamp.now();

  const atualizacao = {
    webhookInscrito: dados.webhookInscrito === true,
    webhookErro: dados.webhookErro || null,
    webhookMetodo:
      dados.webhookMetodo ||
      (tipo === "instagram"
        ? "instagram_dashboard_e_page_subscribed_apps"
        : "page_subscribed_apps"),
    webhookAtualizadoEm: atualizadoEm,
    ...(dados.pageId ? { pageId: String(dados.pageId) } : {}),
  };

  const batch = db.batch();

  batch.set(
    db.collection("integracoes_meta_tokens").doc(docId),
    atualizacao,
    { merge: true }
  );

  batch.set(
    db.collection("atendimento_canais").doc(docId),
    atualizacao,
    { merge: true }
  );

  await batch.commit();
}

// ======================================================
// FACEBOOK - TROCAR CÓDIGO POR TOKEN
// ======================================================

async function trocarCodigoFacebook(
  code,
  redirectUri
) {
  const response = await axios.get(
    montarUrlGraph("oauth/access_token"),
    {
      params: {
        client_id: META_APP_ID,
        client_secret: META_APP_SECRET,
        redirect_uri: redirectUri,
        code,
      },
      timeout: HTTP_TIMEOUT,
    }
  );

  if (!response.data?.access_token) {
    throw new Error(
      "A Meta não retornou o token do Facebook."
    );
  }

  return response.data.access_token;
}

async function trocarCodigoInstagram(code, redirectUri) {
  const response = await axios.post(
    "https://api.instagram.com/oauth/access_token",
    new URLSearchParams({
      client_id: META_APP_ID,
      client_secret: META_APP_SECRET,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code: String(code),
    }).toString(),
    {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      timeout: HTTP_TIMEOUT,
    }
  );

  const token = response.data?.access_token;
  if (!token) throw new Error("A Meta não retornou o token do Instagram.");
  return token;
}

async function obterTokenLongaDuracaoInstagram(tokenCurto) {
  const response = await axios.get(
    "https://graph.instagram.com/access_token",
    {
      params: {
        grant_type: "ig_exchange_token",
        client_secret: META_APP_SECRET,
        access_token: tokenCurto,
      },
      timeout: HTTP_TIMEOUT,
    }
  );
  return response.data?.access_token || tokenCurto;
}

async function obterPerfilInstagram(accessToken) {
  const perfil = await instagramGraphGet("me", accessToken, {
    fields: "user_id,username",
  });
  const id = perfil.user_id || perfil.id;
  if (!id) throw new Error("A Meta não retornou o ID da conta Instagram autorizada.");
  return { id: String(id), username: perfil.username || null };
}

async function obterTokenLongaDuracaoFacebook(
  tokenCurto
) {
  const response = await axios.get(
    montarUrlGraph("oauth/access_token"),
    {
      params: {
        grant_type: "fb_exchange_token",
        client_id: META_APP_ID,
        client_secret: META_APP_SECRET,
        fb_exchange_token: tokenCurto,
      },
      timeout: HTTP_TIMEOUT,
    }
  );

  return (
    response.data?.access_token ||
    tokenCurto
  );
}

// ======================================================
// DIAGNÓSTICO DE PERMISSÕES DO FACEBOOK
// ======================================================

async function diagnosticarPermissoesFacebook(accessToken) {
  // A Meta retorna o estado efetivo das permissões concedidas ao usuário.
  // Nunca registrar nem devolver o access token ao navegador.
  const resposta = await graphGet("me/permissions", accessToken);
  const permissoes = Array.isArray(resposta?.data) ? resposta.data : [];
  const mapa = Object.fromEntries(
    permissoes.map((item) => [String(item.permission), String(item.status)])
  );

  return {
    permissoes,
    pagesShowList: mapa.pages_show_list || "não retornada",
    pagesReadEngagement: mapa.pages_read_engagement || "não retornada",
    pagesManageMetadata: mapa.pages_manage_metadata || "não retornada",
    pagesMessaging: mapa.pages_messaging || "não retornada",
  };
}

// ======================================================
// BUSCAR PÁGINAS DO FACEBOOK
// ======================================================

async function buscarPaginasFacebook(accessToken) {
  const paginas = [];

  let url = montarUrlGraph("me/accounts");

  let params = {
    fields: "id,name,access_token,tasks",
    limit: 100,
    access_token: accessToken,
  };

  for (
    let pagina = 0;
    pagina < 10 && url;
    pagina += 1
  ) {
    const response = await axios.get(url, {
      params,
      timeout: HTTP_TIMEOUT,
    });

    paginas.push(
      ...(response.data?.data || [])
    );

    url = response.data?.paging?.next || null;
    params = undefined;
  }

  return paginas;
}

// ======================================================
// INSCRIÇÃO DO FACEBOOK NOS WEBHOOKS
// ======================================================

async function inscreverPaginaWebhook(
  pageId,
  pageToken
) {
  const result = await graphPost(
    `${pageId}/subscribed_apps`,
    pageToken,
    {},
    {
      subscribed_fields:
        "messages,messaging_postbacks,message_echoes,message_deliveries,message_reads",
    }
  );

  return result?.success === true;
}
// ======================================================
// INSTAGRAM: LOCALIZAR CONTAS E PÁGINAS VINCULADAS
// ======================================================

async function buscarContasInstagramAtribuidas(
  accessToken
) {
  const contas = [];

  let url = montarUrlGraph(
    "me/assigned_instagram_accounts"
  );

  let params = {
    fields: "id,username",
    limit: 100,
    access_token: accessToken,
  };

  for (
    let pagina = 0;
    pagina < 10 && url;
    pagina += 1
  ) {
    const response = await axios.get(url, {
      params,
      timeout: HTTP_TIMEOUT,
    });

    contas.push(
      ...(response.data?.data || [])
    );

    url = response.data?.paging?.next || null;
    params = undefined;
  }

  return contas;
}

async function encontrarPaginaDaContaInstagram(
  instagramId,
  paginas
) {
  for (const pagina of paginas) {
    if (!pagina?.id || !pagina?.access_token) {
      continue;
    }

    try {
      const vinculada = await graphGet(
        `${pagina.id}`,
        pagina.access_token,
        {
          fields:
            "instagram_business_account{id,username},connected_instagram_account{id,username}",
        }
      );

      const contasVinculadas = [
        vinculada.instagram_business_account,
        vinculada.connected_instagram_account,
      ].filter(Boolean);

      const ig = contasVinculadas.find(
        (conta) =>
          conta?.id &&
          String(conta.id) === String(instagramId)
      );

      if (ig) {
        return {
          pageId: String(pagina.id),
          pageName:
            pagina.name || "Página do Facebook",
          pageAccessToken: pagina.access_token,
          instagramUsername: ig.username || null,
        };
      }
    } catch (error) {
      console.warn(
        `[Meta Instagram] Não foi possível verificar a Página ${pagina.id}:`,
        erroMeta(error)
      );
    }
  }

  return null;
}

async function inscreverInstagramWebhook(instagramId) {
  // No fluxo Instagram Login, a assinatura dos campos do webhook é feita
  // no painel do app (Instagram > Webhooks), não pela edge subscribed_apps
  // da Página. A conexão OAuth é salva e o status fica pendente até a
  // assinatura ser configurada e verificada no painel da Meta.
  if (String(instagramId) !== String(META_TARGET_INSTAGRAM_ID)) {
    throw new Error(`Conta Instagram não autorizada para esta instalação. Esperada: ${META_TARGET_INSTAGRAM_ID}.`);
  }
  return false;
}

// ======================================================
// INICIAR AUTORIZAÇÃO INSTAGRAM
// ======================================================

router.get(
  "/instagram/autorizar",
  autenticar,
  async (req, res) => {
    try {
      validarConfiguracaoBase();

      if (!META_INSTAGRAM_CONFIG_ID) {
        throw new Error(
          "Configure META_INSTAGRAM_CONFIG_ID (ou META_LOGIN_CONFIG_ID) no backend."
        );
      }

      const redirectUri =
        obterRedirectUri("instagram");

      const state = await criarEstado(
        "instagram",
        req.usuario
      );

      const url = new URL("https://www.instagram.com/oauth/authorize");
      url.searchParams.set("client_id", META_APP_ID);
      url.searchParams.set("redirect_uri", redirectUri);
      url.searchParams.set("response_type", "code");
      url.searchParams.set("scope", INSTAGRAM_SCOPES);
      url.searchParams.set("state", state);
      url.searchParams.set("enable_fb_login", "0");
      url.searchParams.set("force_authentication", "1");

      return res.json({
        sucesso: true,
        urlAutorizacao: url.toString(),
      });
    } catch (error) {
      console.error(
        "[Meta Instagram] Erro ao iniciar login:",
        erroMeta(error)
      );

      return res.status(500).json({
        sucesso: false,
        mensagem: erroMeta(error),
      });
    }
  }
);

// ======================================================
// INICIAR AUTORIZAÇÃO FACEBOOK / MESSENGER
// ======================================================

router.get(
  "/facebook/autorizar",
  autenticar,
  async (req, res) => {
    try {
      validarConfiguracaoBase();

      const redirectUri =
        obterRedirectUri("facebook");

      const state = await criarEstado(
        "facebook",
        req.usuario
      );

      const url = new URL(
        `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
      );

      url.searchParams.set(
        "client_id",
        META_APP_ID
      );

      url.searchParams.set(
        "redirect_uri",
        redirectUri
      );

      url.searchParams.set(
        "response_type",
        "code"
      );

      url.searchParams.set(
        "scope",
        FACEBOOK_SCOPES
      );

      // Solicita novamente permissões que tenham sido recusadas anteriormente.
      // A aprovação final continua dependendo das permissões do app e do acesso
      // real do perfil à Página no Meta Business.
      url.searchParams.set("auth_type", "rerequest");
      url.searchParams.set("return_scopes", "true");
      url.searchParams.set("state", state);

      return res.json({
        sucesso: true,
        urlAutorizacao: url.toString(),
      });
    } catch (error) {
      console.error(
        "[Meta Facebook] Erro ao iniciar login:",
        erroMeta(error)
      );

      return res.status(500).json({
        sucesso: false,
        mensagem: erroMeta(error),
      });
    }
  }
);

// ======================================================
// CALLBACK INSTAGRAM
// ======================================================

router.get(
  "/instagram/callback",
  async (req, res) => {
    try {
      if (req.query.error) {
        console.warn(
          "[Meta Instagram] Login recusado:",
          req.query.error_description ||
            req.query.error
        );

        return res.redirect(
          obterRetornoGestao("instagram_erro")
        );
      }

      const { code, state } = req.query;

      if (!code || !state) {
        throw new Error(
          "Código ou state não recebido da Meta."
        );
      }

      const dados =
        await validarEConsumirEstado(
          state,
          "instagram"
        );

      const redirectUri =
        obterRedirectUri("instagram");

      // Instagram Login é um fluxo separado do Facebook Login.
      // Não procuramos /me/accounts nem exigimos Página vinculada aqui.
      const tokenCurto = await trocarCodigoInstagram(code, redirectUri);
      const accessToken = await obterTokenLongaDuracaoInstagram(tokenCurto);
      const conta = await obterPerfilInstagram(accessToken);

      if (String(conta.id) !== String(META_TARGET_INSTAGRAM_ID)) {
        throw new Error(
          `A conta autorizada foi @${conta.username || conta.id} (${conta.id}), mas esta instalação aceita somente @_doutordetodos (${META_TARGET_INSTAGRAM_ID}). Saia da conta errada no Instagram e autorize novamente.`
        );
      }

      await salvarIntegracao({
        tipo: "instagram",
        id: conta.id,
        nome: conta.username ? `@${conta.username}` : "Instagram profissional",
        username: conta.username,
        accessToken,
        pageId: null,
        pageAccessToken: null,
        instagramId: conta.id,
        tokenTipo: "instagram_long_lived_user_access_token",
        webhookMetodo: "instagram_dashboard_webhooks",
        webhookInscrito: false,
        usuarioId: dados.usuarioId,
        empresaId: dados.empresaId,
      });

      await atualizarEstadoWebhook("instagram", conta.id, {
        webhookInscrito: false,
        webhookErro: "Pendente: assine o campo messages em Instagram > Webhooks no painel do aplicativo Meta.",
        webhookMetodo: "instagram_dashboard_webhooks",
      });

      const salvas = 1;
      const falhas = [
        "Conta autorizada. Falta concluir a assinatura do webhook do Instagram no painel da Meta.",
      ];

      const resultado = falhas.length
        ? "instagram_parcial"
        : "instagram_conectado";

      return res.redirect(
        obterRetornoGestao(resultado)
      );
    } catch (error) {
      console.error(
        "[Meta Instagram] Erro no callback:",
        erroMeta(error)
      );

      return res.redirect(
        obterRetornoGestao("instagram_erro")
      );
    }
  }
);
// ======================================================
// CALLBACK FACEBOOK / MESSENGER
// ======================================================

router.get(
  "/facebook/callback",
  async (req, res) => {
    try {
      if (req.query.error) {
        console.warn(
          "[Meta Facebook] Login recusado:",
          req.query.error_description ||
            req.query.error
        );

        return res.redirect(
          obterRetornoGestao("facebook_erro")
        );
      }

      const { code, state } = req.query;

      if (!code || !state) {
        throw new Error(
          "Código ou state não recebido da Meta."
        );
      }

      const dados =
        await validarEConsumirEstado(
          state,
          "facebook"
        );

      const redirectUri =
        obterRedirectUri("facebook");

      const tokenCurto =
        await trocarCodigoFacebook(
          code,
          redirectUri
        );

      const tokenUsuario =
        await obterTokenLongaDuracaoFacebook(
          tokenCurto
        );

      // Primeiro verifica quais permissões a Meta realmente concedeu.
      const diagnosticoPermissoes =
        await diagnosticarPermissoesFacebook(tokenUsuario);

      console.log("[Meta Facebook] Permissões concedidas:", {
        pagesShowList: diagnosticoPermissoes.pagesShowList,
        pagesReadEngagement: diagnosticoPermissoes.pagesReadEngagement,
        pagesManageMetadata: diagnosticoPermissoes.pagesManageMetadata,
        pagesMessaging: diagnosticoPermissoes.pagesMessaging,
      });

      if (diagnosticoPermissoes.pagesShowList !== "granted") {
        throw new Error(
          `A Meta não concedeu pages_show_list (status: ${diagnosticoPermissoes.pagesShowList}). Reautorize o Facebook e aceite a permissão de listar Páginas. Confira também se o aplicativo possui acesso aprovado a essa permissão.`
        );
      }

      const paginas = await buscarPaginasFacebook(tokenUsuario);

      // Loga somente identificadores e nomes públicos das Páginas; nunca tokens.
      console.log(
        "[Meta Facebook] Páginas disponibilizadas ao perfil:",
        paginas.map((pagina) => ({ id: String(pagina.id), nome: pagina.name || null, tarefas: pagina.tasks || [] }))
      );

      if (!paginas.length) {
        throw new Error(
          `A permissão pages_show_list foi concedida, mas /me/accounts não retornou nenhuma Página. O perfil usado no login precisa ter acesso à Página ${META_TARGET_PAGE_ID} no Facebook/Meta Business, e o aplicativo precisa estar autorizado para esse ativo.`
        );
      }

      const paginaAlvo = paginas.find(
        (pagina) => String(pagina.id) === String(META_TARGET_PAGE_ID)
      );

      if (!paginaAlvo) {
        const nomes = paginas
          .map((pagina) => `${pagina.name || "Sem nome"} (${pagina.id})`)
          .join(", ");

        throw new Error(
          `O perfil autorizou o aplicativo, mas não disponibilizou a Página Doutor de Todos (${META_TARGET_PAGE_ID}). Páginas retornadas pela Meta: ${nomes}. Entre com o perfil que tem acesso à Página correta e conceda acesso ao aplicativo. O sistema não cadastrará outra Página automaticamente.`
        );
      }

      let salvas = 0;
      const falhas = [];

      for (const pagina of [paginaAlvo]) {
        if (!pagina?.id || !pagina?.access_token) {
          const tarefas = Array.isArray(pagina?.tasks) ? pagina.tasks.join(", ") : "não informadas";
          throw new Error(
            `A Página ${META_TARGET_PAGE_ID} foi listada, mas a Meta não forneceu o Page Access Token. Tarefas retornadas: ${tarefas}. Revise o acesso do perfil à Página e as permissões pages_read_engagement/pages_manage_metadata.`
          );
        }

        await salvarIntegracao({
          tipo: "facebook",
          id: String(pagina.id),
          nome:
            pagina.name ||
            "Página do Facebook",

          accessToken: pagina.access_token,
          pageAccessToken: pagina.access_token,

          pageId: String(pagina.id),
          tokenTipo: "page_access_token",
          webhookMetodo: "page_subscribed_apps",
          webhookInscrito: false,

          usuarioId: dados.usuarioId,
          empresaId: dados.empresaId,
        });

        try {
          const inscrita =
            await inscreverPaginaWebhook(
              String(pagina.id),
              pagina.access_token
            );

          await atualizarEstadoWebhook("facebook", pagina.id, {
            webhookInscrito: inscrita,
            webhookErro: inscrita
              ? null
              : "A Meta não confirmou a inscrição da Página.",
            webhookMetodo: "page_subscribed_apps",
          });

          if (!inscrita) {
            falhas.push(
              `${pagina.name || pagina.id}: inscrição não confirmada.`
            );
          }
        } catch (webhookError) {
          console.error(
            `[Meta Facebook] Falha ao inscrever Página ${pagina.id}:`,
            erroMeta(webhookError)
          );

          await atualizarEstadoWebhook("facebook", pagina.id, {
            webhookInscrito: false,
            webhookErro: erroMeta(webhookError),
            webhookMetodo: "page_subscribed_apps",
          }).catch((erroAtualizacao) => {
            console.error(
              "[Meta Facebook] Não foi possível registrar a falha do webhook:",
              erroMeta(erroAtualizacao)
            );
          });

          falhas.push(
            `${pagina.name || pagina.id}: ${erroMeta(webhookError)}`
          );
        }

        salvas += 1;
      }

      if (!salvas) {
        throw new Error(
          "Não foi possível salvar nenhuma Página."
        );
      }

      return res.redirect(
        obterRetornoGestao(
          falhas.length
            ? "facebook_parcial"
            : "facebook_conectado"
        )
      );
    } catch (error) {
      console.error(
        "[Meta Facebook] Erro no callback:",
        erroMeta(error)
      );

      return res.redirect(
        obterRetornoGestao("facebook_erro")
      );
    }
  }
);

// ======================================================
// ENVIAR MENSAGEM INSTAGRAM / FACEBOOK
// POST /api/meta/enviar
// ======================================================

router.post(
  "/enviar",
  autenticar,
  async (req, res) => {
    try {
      const {
        conversationId,
        texto,
      } = req.body || {};

      if (
        typeof conversationId !== "string" ||
        !conversationId.trim() ||
        typeof texto !== "string" ||
        !texto.trim()
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Informe a conversa e o texto da mensagem.",
        });
      }

      const mensagemTexto = texto.trim();

      if (mensagemTexto.length > 2000) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "A mensagem ultrapassa o limite permitido.",
        });
      }

      const conversaRef = db
        .collection("atendimento_conversas")
        .doc(conversationId);

      const conversaSnapshot =
        await conversaRef.get();

      if (!conversaSnapshot.exists) {
        return res.status(404).json({
          sucesso: false,
          mensagem: "Conversa não encontrada.",
        });
      }

      const conversa =
        conversaSnapshot.data() || {};

      const canal = String(
        conversa.canal ||
          conversa.tipoCanal ||
          ""
      ).toLowerCase();

      if (
        !["instagram", "facebook"].includes(canal)
      ) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Esta rota aceita somente Instagram e Facebook.",
        });
      }

      const empresaId =
        obterEmpresaId(req.usuario);

      if (
        String(conversa.empresaId || "") !==
        String(empresaId)
      ) {
        return res.status(403).json({
          sucesso: false,
          mensagem:
            "Você não tem autorização para acessar esta conversa.",
        });
      }

      const contaId = String(
        conversa.metaContaId ||
          conversa.instagramId ||
          conversa.pageId ||
          ""
      );

      if (!contaId) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "A conversa não possui uma conta Meta vinculada.",
        });
      }

      const tokenId =
        conversa.metaTokenId ||
        `${canal}_${contaId}`;

      const tokenSnapshot = await db
        .collection("integracoes_meta_tokens")
        .doc(tokenId)
        .get();

      if (!tokenSnapshot.exists) {
        return res.status(404).json({
          sucesso: false,
          mensagem:
            "Token da conta não encontrado. Reconecte o canal.",
        });
      }

      const integracao =
        tokenSnapshot.data() || {};

      if (
        integracao.tipo !== canal ||
        String(integracao.empresaId || "") !==
          String(empresaId) ||
        !integracao.ativo ||
        !integracao.accessToken
      ) {
        return res.status(403).json({
          sucesso: false,
          mensagem:
            "A integração não está autorizada ou está desconectada.",
        });
      }

      const destinatario = String(
        conversa.contatoId || ""
      ).trim();

      if (!destinatario) {
        return res.status(400).json({
          sucesso: false,
          mensagem:
            "Identificador do contato não encontrado.",
        });
      }

      const contaRemetente =
        canal === "instagram"
          ? String(
              integracao.instagramId ||
                conversa.instagramId ||
                contaId
            )
          : String(
              integracao.pageId ||
                conversa.pageId ||
                contaId
            );

      const corpoMensagem = {
        recipient: { id: destinatario },
        message: { text: mensagemTexto },
      };

      const response = canal === "instagram"
        ? await instagramGraphPost(
            `${contaRemetente}/messages`,
            integracao.accessToken,
            corpoMensagem
          )
        : await graphPost(
            `${contaRemetente}/messages`,
            integracao.pageAccessToken || integracao.accessToken,
            corpoMensagem
          );

      const messageId =
        response?.message_id ||
        response?.message?.mid ||
        null;

      const mensagemDocId = messageId
        ? crypto
            .createHash("sha256")
            .update(String(messageId))
            .digest("hex")
        : crypto.randomUUID();

      const criadoEm = Timestamp.now();

      const mensagemRef = conversaRef
        .collection("mensagens")
        .doc(mensagemDocId);

      await db.runTransaction(
        async (transaction) => {
          transaction.set(mensagemRef, {
            canal,
            direcao: "enviada",
            texto: mensagemTexto,
            conteudo: mensagemTexto,
            tipo: "text",
            contatoId: destinatario,
            metaMessageId: messageId,
            criadoEm,
            status: "enviada",
            enviadoPor: req.usuario.uid,
          });

          transaction.set(
            conversaRef,
            {
              ultimaMensagem: mensagemTexto,
              ultimaDirecao: "enviada",
              atualizadoEm: criadoEm,
              ultimaMensagemId: messageId,
              status: "aberta",
            },
            { merge: true }
          );
        }
      );

      return res.status(200).json({
        sucesso: true,
        mensagem:
          "Mensagem enviada pela Meta.",
        messageId,
      });
    } catch (error) {
      const status =
        error?.response?.status || 500;

      const detalhe = erroMeta(error);

      const codigoMeta =
        error?.response?.data?.error?.code ||
        null;

      console.error(
        "[Meta] Erro no envio:",
        {
          status,
          codigoMeta,
          detalhe,
        }
      );

      return res
        .status(
          status >= 400 && status < 600
            ? status
            : 500
        )
        .json({
          sucesso: false,
          mensagem:
            "Não foi possível enviar a mensagem pelo Instagram/Facebook.",
          detalhe,
          codigoMeta,
        });
    }
  }
);

// ======================================================
// SINCRONIZAR CAIXA DE ENTRADA FACEBOOK / INSTAGRAM
// POST /api/meta/sincronizar
//
// A listagem oficial das conversas de Messenger e Instagram
// usa a edge da Página e um Page Access Token. Para Instagram,
// a Página precisa estar vinculada à conta profissional e o
// token precisa ter as permissões instagram_basic e
// instagram_manage_messages, além das permissões de Página.
// O login Instagram independente (graph.instagram.com) continua
// preservado para o fluxo atual, mas sozinho não fornece Page Token.
// ======================================================

function dataMetaParaTimestamp(valor) {
  if (!valor) return Timestamp.now();
  const data = new Date(valor);
  return Number.isNaN(data.getTime())
    ? Timestamp.now()
    : Timestamp.fromDate(data);
}

function extrairParticipantes(conversaMeta) {
  const dados = conversaMeta?.participants?.data || [];
  return Array.isArray(dados) ? dados : [];
}

function montarIdConversaMeta(canal, empresaId, contaId, contatoId) {
  return `${canal}_${empresaId}_${contaId}_${contatoId}`
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, 900);
}

async function buscarTodasPaginasGraph(path, accessToken, params = {}, maxPaginas = 5) {
  const resultados = [];
  let cursor = null;

  for (let pagina = 0; pagina < maxPaginas; pagina += 1) {
    const resposta = await graphGet(path, accessToken, {
      ...params,
      ...(cursor ? { after: cursor } : {}),
    });
    resultados.push(...(Array.isArray(resposta?.data) ? resposta.data : []));
    cursor = resposta?.paging?.cursors?.after || null;
    if (!resposta?.paging?.next || !cursor) break;
  }

  return resultados;
}

function normalizarMensagemMeta(mensagem, canal, contaId, contatoId, contaNome) {
  const remetenteId = String(mensagem?.from?.id || "");
  const enviada = remetenteId === String(contaId);
  const texto = mensagem?.message || mensagem?.text || "";
  const attachments = mensagem?.attachments?.data || [];
  const messageId = mensagem?.id || null;
  const criadoEm = dataMetaParaTimestamp(mensagem?.created_time);

  return {
    id: messageId,
    canal,
    direcao: enviada ? "enviada" : "recebida",
    texto,
    conteudo: texto,
    tipo: attachments.length ? "attachment" : "text",
    attachments,
    contatoId,
    remetenteId: remetenteId || null,
    remetenteNome: mensagem?.from?.name || null,
    destinatarioId: mensagem?.to?.data?.[0]?.id || null,
    metaMessageId: messageId,
    criadoEm,
    status: "recebida",
    origem: "meta_sync",
    ...(contaNome ? { contaNome } : {}),
  };
}

async function sincronizarCanalMeta({ canal, integracao, empresaId }) {
  const pageId = String(integracao.pageId || integracao.metaId || "");
  const pageToken = integracao.pageAccessToken ||
    (integracao.tipo === "facebook" ? integracao.accessToken : null);

  if (!pageId || !pageToken) {
    throw new Error(
      canal === "instagram"
        ? "Para importar o Direct, conecte também a Página do Facebook vinculada ao Instagram com as permissões instagram_basic e instagram_manage_messages. O token do Instagram Login independente não substitui o token da Página nesta consulta."
        : "A integração não possui Page ID ou Page Access Token válido. Reconecte o Facebook."
    );
  }

  const contaId = canal === "instagram"
    ? String(integracao.instagramId || META_TARGET_INSTAGRAM_ID)
    : pageId;
  const plataforma = canal === "instagram" ? "instagram" : "messenger";

  const threads = await buscarTodasPaginasGraph(
    `${pageId}/conversations`,
    pageToken,
    {
      platform: plataforma,
      fields: "id,updated_time,participants",
      limit: 100,
    },
    5
  );

  let conversasImportadas = 0;
  let mensagensImportadas = 0;
  const avisos = [];

  for (const thread of threads) {
    const participantes = extrairParticipantes(thread);
    const contato = participantes.find(
      (p) => String(p?.id || "") !== String(contaId) &&
        String(p?.id || "") !== String(pageId)
    );
    const contatoId = String(contato?.id || "");

    if (!thread?.id || !contatoId) {
      avisos.push(`Conversa ${thread?.id || "sem ID"} ignorada: participante externo não identificado.`);
      continue;
    }

    const conversaId = montarIdConversaMeta(canal, empresaId, contaId, contatoId);
    const conversaRef = db.collection("atendimento_conversas").doc(conversaId);
    const nomeContato = contato?.name || contato?.username || null;

    const listaMensagens = await buscarTodasPaginasGraph(
      `${thread.id}/messages`,
      pageToken,
      {
        fields: "id,created_time,from,to,message,attachments",
        limit: 100,
      },
      3
    );

    const mensagensOrdenadas = listaMensagens.sort((a, b) =>
      new Date(a.created_time || 0).getTime() - new Date(b.created_time || 0).getTime()
    );

    const batch = db.batch();
    let ultimaMensagem = null;
    let ultimaDirecao = null;

    for (const mensagem of mensagensOrdenadas) {
      const normalizada = normalizarMensagemMeta(
        mensagem,
        canal,
        contaId,
        contatoId,
        integracao.username || integracao.nome || null
      );
      const messageKey = normalizada.metaMessageId
        ? crypto.createHash("sha256").update(String(normalizada.metaMessageId)).digest("hex")
        : crypto.randomUUID();
      const mensagemRef = conversaRef.collection("mensagens").doc(messageKey);
      const { id: _id, ...dadosMensagem } = normalizada;
      batch.set(mensagemRef, dadosMensagem, { merge: true });
      mensagensImportadas += 1;
      if (normalizada.texto || normalizada.attachments?.length) {
        ultimaMensagem = normalizada.texto || "Anexo recebido";
        ultimaDirecao = normalizada.direcao;
      }
    }

    const atualizadoEm = dataMetaParaTimestamp(thread.updated_time);
    batch.set(conversaRef, {
      canal,
      tipoCanal: canal,
      plataforma: canal === "instagram" ? "Instagram" : "Facebook",
      origem: "meta_sync",
      empresaId,
      contatoId,
      contatoNome: nomeContato,
      nome: nomeContato,
      metaContaId: contaId,
      metaConversaId: String(thread.id),
      metaTokenId: canal === "instagram" ? `instagram_${contaId}` : `facebook_${pageId}`,
      pageId,
      ...(canal === "instagram" ? { instagramId: contaId } : {}),
      ultimaMensagem: ultimaMensagem || "",
      ultimaDirecao: ultimaDirecao || null,
      atualizadoEm,
      status: "aberta",
      sincronizadoEm: Timestamp.now(),
    }, { merge: true });

    await batch.commit();
    conversasImportadas += 1;
  }

  return { conversasImportadas, mensagensImportadas, avisos };
}

router.post(
  "/sincronizar",
  autenticar,
  async (req, res) => {
    try {
      const canal = String(req.body?.canal || "").toLowerCase();
      if (!["facebook", "instagram"].includes(canal)) {
        return res.status(400).json({
          sucesso: false,
          mensagem: "Informe canal como facebook ou instagram.",
        });
      }

      const empresaId = obterEmpresaId(req.usuario);
      let integracao = null;

      if (canal === "facebook") {
        const ref = db.collection("integracoes_meta_tokens").doc(`facebook_${META_TARGET_PAGE_ID}`);
        const snap = await ref.get();
        if (snap.exists) integracao = snap.data() || null;
      } else {
        // Para ler Direct pelo endpoint oficial Page Conversations,
        // usamos o token da Página vinculada ao Instagram.
        const igRef = db.collection("integracoes_meta_tokens").doc(`instagram_${META_TARGET_INSTAGRAM_ID}`);
        const igSnap = await igRef.get();
        const ig = igSnap.exists ? igSnap.data() || {} : {};
        const fbRef = db.collection("integracoes_meta_tokens").doc(`facebook_${META_TARGET_PAGE_ID}`);
        const fbSnap = await fbRef.get();
        const fb = fbSnap.exists ? fbSnap.data() || {} : {};
        if (fbSnap.exists) {
          integracao = {
            ...fb,
            tipo: "facebook",
            instagramId: ig.instagramId || META_TARGET_INSTAGRAM_ID,
            username: ig.username || null,
          };
        }
      }

      if (!integracao || integracao.ativo !== true || !integracao.accessToken) {
        return res.status(404).json({
          sucesso: false,
          mensagem: "Canal Meta não conectado ou token inativo. Conecte a conta antes de sincronizar.",
        });
      }

      if (String(integracao.empresaId || "") !== String(empresaId)) {
        return res.status(403).json({
          sucesso: false,
          mensagem: "A integração não pertence a esta empresa.",
        });
      }

      const resultado = await sincronizarCanalMeta({ canal, integracao, empresaId });
      return res.status(200).json({
        sucesso: true,
        mensagem: "Sincronização concluída. As conversas permitidas pela Meta foram gravadas no atendimento.",
        canal,
        ...resultado,
      });
    } catch (error) {
      const status = error?.response?.status || 500;
      console.error("[Meta] Erro ao sincronizar inbox:", erroMeta(error));
      return res.status(status >= 400 && status < 600 ? status : 500).json({
        sucesso: false,
        mensagem: "Não foi possível sincronizar as conversas da Meta.",
        detalhe: erroMeta(error),
        codigoMeta: error?.response?.data?.error?.code || null,
      });
    }
  }
);

// ======================================================
// DESCONECTAR SEM APAGAR HISTÓRICO
// ======================================================

async function desconectarMeta(tipo, req, res) {
  try {
    const id = String(
      req.params.id || ""
    ).trim();

    if (!idSeguro(id)) {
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

    if (
      canal.empresaId &&
      canal.empresaId !== empresaId &&
      !podeAdministrar(req.usuario)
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
      !podeAdministrar(req.usuario)
    ) {
      return res.status(403).json({
        sucesso: false,
        mensagem:
          "Você não tem permissão para desconectar esta conta.",
      });
    }

    const batch = db.batch();

    // Remove o token ativo.
    batch.delete(tokenRef);

    // Mantém o registro do canal para preservar
    // a identificação e o histórico das conversas.
    batch.set(
      canalRef,
      {
        status: "desconectado",
        ativo: false,
        webhookInscrito: false,
        desconectadoEm: Timestamp.now(),
        desconectadoPor: req.usuario.uid,
      },
      { merge: true }
    );

    await batch.commit();

    return res.status(200).json({
      sucesso: true,
      mensagem:
        "Conta desconectada. As conversas e mensagens existentes foram preservadas. Para revogar o acesso integralmente, remova também o aplicativo nas configurações da Meta.",
    });
  } catch (error) {
    console.error(
      `[Meta ${tipo}] Erro ao desconectar:`,
      erroMeta(error)
    );

    return res.status(500).json({
      sucesso: false,
      mensagem:
        "Não foi possível desconectar a conta.",
      detalhe: erroMeta(error),
    });
  }
}

// ======================================================
// ROTA DESCONECTAR INSTAGRAM
// DELETE /api/meta/instagram/:id
// ======================================================

router.delete(
  "/instagram/:id",
  autenticar,
  (req, res) =>
    desconectarMeta("instagram", req, res)
);

// ======================================================
// ROTA DESCONECTAR FACEBOOK
// DELETE /api/meta/facebook/:id
// ======================================================

router.delete(
  "/facebook/:id",
  autenticar,
  (req, res) =>
    desconectarMeta("facebook", req, res)
);

// ======================================================
// CONSULTAR STATUS DAS CONEXÕES META
// GET /api/meta/status
// ======================================================

router.get(
  "/status",
  autenticar,
  async (req, res) => {
    try {
      const empresaId =
        obterEmpresaId(req.usuario);

      // Lê os canais sem consulta composta para não depender de índice
      // adicional. A coleção contém apenas metadados seguros da conexão.
      const snapshot = await db
        .collection("atendimento_canais")
        .where("empresaId", "==", empresaId)
        .get();

      const documentosMeta = snapshot.docs.filter((doc) => {
        const data = doc.data() || {};
        const canal = String(data.canal || data.tipo || "").toLowerCase();
        return ["instagram", "facebook"].includes(canal);
      });

      // Recupera metadados do canal caso uma versão anterior tenha salvo
      // o token, mas não tenha criado o documento correspondente em
      // atendimento_canais. O token permanece somente no backend.
      const tokensSnapshot = await db
        .collection("integracoes_meta_tokens")
        .where("empresaId", "==", empresaId)
        .get();

      const idsDeCanais = new Set(documentosMeta.map((doc) => doc.id));
      const batchReparo = db.batch();
      let houveReparo = false;

      for (const tokenDoc of tokensSnapshot.docs) {
        if (idsDeCanais.has(tokenDoc.id)) continue;
        const token = tokenDoc.data() || {};
        const canal = String(token.canal || token.tipo || "").toLowerCase();
        if (!["instagram", "facebook"].includes(canal)) continue;

        const canalData = {
          id: tokenDoc.id,
          tipo: canal,
          canal,
          nome: token.username
            ? `@${token.username}`
            : canal === "instagram"
              ? "Instagram profissional"
              : "Página do Facebook",
          username: token.username || null,
          provider: "Meta",
          plataforma: canal,
          status: token.ativo === true ? "conectado" : "desconectado",
          ativo: token.ativo === true,
          metaId: token.metaId || token.instagramId || token.pageId || null,
          metaContaId: token.metaId || token.instagramId || token.pageId || null,
          pageId: token.pageId || null,
          instagramId: token.instagramId || null,
          conectadoPor: token.conectadoPor || null,
          empresaId,
          tokenTipo: token.tokenTipo || null,
          webhookMetodo: token.webhookMetodo || null,
          webhookInscrito: token.webhookInscrito === true,
          webhookErro: token.webhookErro || null,
          atualizadoEm: token.atualizadoEm || Timestamp.now(),
        };

        batchReparo.set(
          db.collection("atendimento_canais").doc(tokenDoc.id),
          canalData,
          { merge: true }
        );
        houveReparo = true;
      }

      if (houveReparo) await batchReparo.commit();

      const canais = await Promise.all(
        documentosMeta.map(async (doc) => {
          const data = doc.data() || {};
          const canal = String(data.canal || data.tipo || "").toLowerCase();
          const tokenSnapshot = await db
            .collection("integracoes_meta_tokens")
            .doc(doc.id)
            .get();
          const token = tokenSnapshot.exists
            ? tokenSnapshot.data() || {}
            : {};

          const conectado =
            data.ativo === true &&
            String(data.status || "").toLowerCase() === "conectado" &&
            tokenSnapshot.exists &&
            token.ativo === true &&
            Boolean(token.accessToken);

          return {
            id: doc.id,
            canal,
            tipo: canal,
            nome: data.nome || data.username || null,
            username: data.username || null,
            metaId: data.metaId || data.metaContaId || null,
            metaContaId: data.metaContaId || data.metaId || null,
            pageId: data.pageId || null,
            instagramId: data.instagramId || null,
            status: conectado ? "conectado" : "desconectado",
            ativo: conectado,
            webhookInscrito: data.webhookInscrito === true,
            webhookErro: data.webhookErro || null,
            atualizadoEm: data.atualizadoEm || null,
          };
        })
      );

      return res.status(200).json({
        sucesso: true,
        empresaId,
        canais,
      });
    } catch (error) {
      console.error(
        "[Meta] Erro ao consultar status:",
        erroMeta(error)
      );

      return res.status(500).json({
        sucesso: false,
        mensagem:
          "Não foi possível consultar as conexões.",
      });
    }
  }
);

// ======================================================
// EXPORTAÇÃO
// ======================================================

module.exports = router;
