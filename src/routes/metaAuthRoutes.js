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

const META_APP_ID = process.env.META_APP_ID;
const META_APP_SECRET = process.env.META_APP_SECRET_FACEBOOK;

const META_INSTAGRAM_CONFIG_ID =
  process.env.META_INSTAGRAM_CONFIG_ID ||
  process.env.META_LOGIN_CONFIG_ID;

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
  return `${FRONTEND_URL}/whatsapp?meta=${encodeURIComponent(resultado)}`;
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

async function inscreverInstagramWebhook(
  instagramId,
  pageId,
  pageToken
) {
  if (!pageId || !pageToken) {
    throw new Error(
      "A conta Instagram não possui Página vinculada ou token da Página."
    );
  }

  const ok = await inscreverPaginaWebhook(
    pageId,
    pageToken
  );

  if (!ok) {
    throw new Error(
      `A Meta não confirmou a inscrição do webhook da Página ${pageId}.`
    );
  }

  return true;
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

      const url = new URL(
        `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`
      );

      url.searchParams.set(
        "client_id",
        META_APP_ID
      );

      url.searchParams.set(
        "config_id",
        META_INSTAGRAM_CONFIG_ID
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
        "override_default_response_type",
        "true"
      );

      url.searchParams.set("state", state);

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

      const tokenUsuario =
        await trocarCodigoFacebook(
          code,
          redirectUri
        );

      const paginas =
        await buscarPaginasFacebook(
          tokenUsuario
        );

      let contasAtribuidas =
        await buscarContasInstagramAtribuidas(
          tokenUsuario
        );

      // Fallback: procurar Instagram profissional
      // diretamente nas Páginas autorizadas.

      if (!contasAtribuidas.length) {
        for (const pagina of paginas) {
          if (
            !pagina?.id ||
            !pagina?.access_token
          ) {
            continue;
          }

          try {
            const dadosPagina = await graphGet(
              String(pagina.id),
              pagina.access_token,
              {
                fields:
                  "instagram_business_account{id,username},connected_instagram_account{id,username}",
              }
            );

            const ig =
              dadosPagina.instagram_business_account ||
              dadosPagina.connected_instagram_account;

            if (ig?.id) {
              contasAtribuidas.push({
                id: String(ig.id),
                username: ig.username || null,
              });
            }
          } catch (lookupError) {
            console.warn(
              `[Meta Instagram] Não foi possível consultar a conta vinculada à Página ${pagina.id}:`,
              erroMeta(lookupError)
            );
          }
        }
      }

      if (!contasAtribuidas.length) {
        throw new Error(
          "Nenhuma conta profissional do Instagram foi encontrada nas Páginas autorizadas. Confirme se o Instagram é profissional, está vinculado a uma Página e se o Login Configuration concede as permissões necessárias."
        );
      }

      let salvas = 0;
      const falhas = [];

      for (const conta of contasAtribuidas) {
        if (!conta?.id) continue;

        const vinculo =
          await encontrarPaginaDaContaInstagram(
            conta.id,
            paginas
          );

        if (!vinculo) {
          falhas.push(
            `@${conta.username || conta.id}: não foi encontrada uma Página vinculada com token de acesso.`
          );

          continue;
        }

        await salvarIntegracao({
          tipo: "instagram",
          id: String(conta.id),

          nome: conta.username
            ? `@${conta.username}`
            : "Instagram profissional",

          username:
            conta.username ||
            vinculo.instagramUsername,

          accessToken:
            vinculo.pageAccessToken,

          pageAccessToken:
            vinculo.pageAccessToken,

          pageId: vinculo.pageId,

          instagramId: String(conta.id),
          tokenTipo: "page_access_token",
          webhookMetodo: "instagram_dashboard_e_page_subscribed_apps",
          webhookInscrito: false,

          usuarioId: dados.usuarioId,
          empresaId: dados.empresaId,
        });

        try {
          await inscreverInstagramWebhook(
            String(conta.id),
            vinculo.pageId,
            vinculo.pageAccessToken
          );

          await atualizarEstadoWebhook("instagram", conta.id, {
            webhookInscrito: true,
            webhookErro: null,
            webhookMetodo: "instagram_dashboard_e_page_subscribed_apps",
            pageId: vinculo.pageId,
          });
        } catch (webhookError) {
          console.error(
            `[Meta Instagram] Falha ao inscrever webhook @${conta.username || conta.id}:`,
            erroMeta(webhookError)
          );

          await atualizarEstadoWebhook("instagram", conta.id, {
            webhookInscrito: false,
            webhookErro: erroMeta(webhookError),
            webhookMetodo: "instagram_dashboard_e_page_subscribed_apps",
            pageId: vinculo.pageId,
          }).catch((erroAtualizacao) => {
            console.error(
              "[Meta Instagram] Não foi possível registrar a falha do webhook:",
              erroMeta(erroAtualizacao)
            );
          });

          falhas.push(
            `@${conta.username || conta.id}: conta salva, mas a inscrição do webhook falhou: ${erroMeta(webhookError)}`
          );
        }

        salvas += 1;
      }

      if (!salvas) {
        throw new Error(
          falhas.join(" | ") ||
            "Não foi possível salvar uma conta Instagram."
        );
      }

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

      const paginas =
        await buscarPaginasFacebook(
          tokenUsuario
        );

      if (!paginas.length) {
        throw new Error(
          "Nenhuma Página foi encontrada. Verifique pages_show_list e as tarefas de acesso à Página."
        );
      }

      let salvas = 0;
      const falhas = [];

      for (const pagina of paginas) {
        if (
          !pagina?.id ||
          !pagina?.access_token
        ) {
          continue;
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

      const response = await graphPost(
        `${contaRemetente}/messages`,
        integracao.pageAccessToken ||
          integracao.accessToken,
        {
          recipient: {
            id: destinatario,
          },
          message: {
            text: mensagemTexto,
          },
        }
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

      const snapshot = await db
        .collection("atendimento_canais")
        .where("empresaId", "==", empresaId)
        .where("provider", "==", "Meta")
        .get();

      const canais = snapshot.docs.map(
        (doc) => {
          const data = doc.data() || {};

          return {
            id: doc.id,

            canal:
              data.canal ||
              data.tipo,

            nome: data.nome || null,

            status:
              data.status ||
              "desconectado",

            ativo: data.ativo === true,

            pageId:
              data.pageId || null,

            instagramId:
              data.instagramId || null,

            webhookInscrito:
              data.webhookInscrito === true,
          };
        }
      );

      return res.json({
        sucesso: true,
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