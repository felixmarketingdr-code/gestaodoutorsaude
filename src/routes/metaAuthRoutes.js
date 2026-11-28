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

const META_APP_SECRET_FACEBOOK = process.env.META_APP_SECRET_FACEBOOK;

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

// EMPRESA

// ======================================================

function obterEmpresaId(usuario) {

  return (

    usuario.empresaId ||

    usuario.tenantId ||

    usuario.uid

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

    throw new Error(`Configure ${variavel} no Render.`);

  }

  let url;

  try {

    url = new URL(valor);

  } catch {

    throw new Error(`${variavel} não contém uma URL válida.`);

  }

  if (

    url.protocol !== "https:" &&

    url.hostname !== "localhost"

  ) {

    throw new Error(`${variavel} precisa utilizar HTTPS.`);

  }

  return url.toString();

}

// ======================================================

// ESTADO OAUTH

// ======================================================

async function criarEstado(tipo, usuario) {

  if (!META_APP_SECRET_FACEBOOK) {

    throw new Error("META_APP_SECRET_FACEBOOK não configurado.");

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

    .createHmac("sha256", META_APP_SECRET_FACEBOOK)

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

async function validarEConsumirEstado(estado, tipoEsperado) {

  if (!estado || !META_APP_SECRET_FACEBOOK) {

    throw new Error("Estado OAuth inválido.");

  }

  const partes = String(estado).split(".");

  if (partes.length !== 2) {

    throw new Error("Estado OAuth inválido.");

  }

  const [payload, assinatura] = partes;

  const assinaturaEsperada = crypto

    .createHmac("sha256", META_APP_SECRET_FACEBOOK)

    .update(payload)

    .digest("hex");

  const recebido = Buffer.from(assinatura, "hex");

  const esperado = Buffer.from(assinaturaEsperada, "hex");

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

    throw new Error("Autorização expirada ou incompatível.");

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

    const stateData = snapshot.data();

    if (

      stateData.tipo !== tipoEsperado ||

      stateData.usuarioId !== dados.usuarioId ||

      stateData.empresaId !== dados.empresaId

    ) {

      throw new Error("Estado OAuth não corresponde à solicitação.");

    }

    transaction.delete(stateRef);

  });

  return dados;

}

// ======================================================

// SALVAR INTEGRAÇÃO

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

    throw new Error("Dados incompletos para salvar a integração.");

  }

  const tokenRef = db

    .collection("integracoes_meta_tokens")

    .doc(`${tipo}_${id}`);

  const canalRef = db

    .collection("atendimento_canais")

    .doc(`${tipo}_${id}`);

  const batch = db.batch();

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

// INSTAGRAM - AUTORIZAR

// ======================================================

router.get(

  "/instagram/autorizar",

  autenticar,

  async (req, res) => {

    try {

      if (

        !META_APP_ID ||

        !META_APP_SECRET_FACEBOOK ||

        !META_INSTAGRAM_CONFIG_ID

      ) {

        return res.status(500).json({

          sucesso: false,

          mensagem:

            "Configure META_APP_ID, META_APP_SECRET_FACEBOOK e META_INSTAGRAM_CONFIG_ID no Render.",

        });

      }

      const redirectUri = obterRedirectUri("instagram");

      const state = await criarEstado(

        "instagram",

        req.usuario

      );

      const url = new URL(

        `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`

      );

      url.searchParams.set("client_id", META_APP_ID);

      url.searchParams.set("config_id", META_INSTAGRAM_CONFIG_ID);

      url.searchParams.set("redirect_uri", redirectUri);

      url.searchParams.set("response_type", "code");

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

        error.response?.data || error.message

      );

      return res.status(500).json({

        sucesso: false,

        mensagem: "Não foi possível iniciar a conexão com o Instagram.",

      });

    }

  }

);

// ======================================================

// INSTAGRAM - TROCAR CÓDIGO POR TOKEN

// ======================================================

async function trocarCodigoInstagram(code, redirectUri) {

  const response = await axios.get(

    `${GRAPH_URL}/oauth/access_token`,

    {

      params: {

        client_id: META_APP_ID,

        client_secret: META_APP_SECRET_FACEBOOK,

        redirect_uri: redirectUri,

        code,

      },

      timeout: 20000,

    }

  );

  if (!response.data?.access_token) {

    throw new Error("A Meta não retornou o token do Instagram.");

  }

  return response.data.access_token;

}

// ======================================================

// INSTAGRAM - LOCALIZAR CONTAS PROFISSIONAIS

// ======================================================

// Instagram API com Unified Login (Facebook Login for Business).
// As contas compartilhadas com o aplicativo são consultadas por esta borda.
async function buscarContasInstagram(accessToken) {
  const contas = [];
  let url = `${GRAPH_URL}/me/assigned_instagram_accounts`;
  let params = {
    fields: "id,username",
    limit: 100,
    access_token: accessToken,
  };

  for (let pagina = 0; pagina < 10 && url; pagina++) {
    const response = await axios.get(url, {
      params,
      timeout: 20000,
    });

    for (const conta of response.data?.data || []) {
      if (conta?.id) {
        contas.push({
          id: String(conta.id),
          username: conta.username || null,
          accessToken,
        });
      }
    }

    url = response.data?.paging?.next || null;
    params = undefined;
  }

  return contas;
}

// Unified Login: inscreve a própria conta profissional nos webhooks.
async function inscreverInstagramWebhook(instagramId, accessToken) {
  const response = await axios.post(
    `${GRAPH_URL}/${instagramId}/subscribed_apps`,
    null,
    {
      params: {
        subscribed_fields: "messages",
        access_token: accessToken,
      },
      timeout: 20000,
    }
  );

  return response.data?.success === true;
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

            "messages,messaging_postbacks,message_echoes,message_deliveries,message_reads",

          access_token: pageToken,

        },

        timeout: 20000,

      }

    );

    return true;

  } catch (error) {

    console.error(

      `[Meta] Falha ao inscrever Página ${pageId}:`,

      error.response?.data || error.message

    );

    return false;

  }

}

// ======================================================

// INSTAGRAM - CALLBACK

// ======================================================

router.get("/instagram/callback", async (req, res) => {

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

      throw new Error("Código ou state não recebido da Meta.");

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

    const contas = await buscarContasInstagram(accessToken);

    if (!contas.length) {

      throw new Error(

        "Nenhuma conta Instagram profissional foi encontrada. Verifique as Páginas vinculadas e as permissões."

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
        accessToken: conta.accessToken,
        pageId: null,
        instagramId: conta.id,
        usuarioId: dados.usuarioId,
        empresaId: dados.empresaId,
      });

      try {
        const inscrita = await inscreverInstagramWebhook(
          conta.id,
          conta.accessToken
        );
        if (!inscrita) {
          console.warn(
            `[Meta Instagram] A Meta não confirmou a inscrição do webhook para a conta ${conta.id}.`
          );
        }
      } catch (webhookError) {
        console.error(
          `[Meta Instagram] Falha ao inscrever webhook da conta ${conta.id}:`,
          webhookError.response?.data || webhookError.message
        );
      }

      salvas++;
    }

    if (!salvas) {

      throw new Error("Não foi possível salvar a conta Instagram.");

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

});

// ======================================================

// FACEBOOK - AUTORIZAR MESSENGER

// ======================================================

router.get(

  "/facebook/autorizar",

  autenticar,

  async (req, res) => {

    try {

      if (!META_APP_ID || !META_APP_SECRET_FACEBOOK) {

        return res.status(500).json({

          sucesso: false,

          mensagem: "Configure META_APP_ID e META_APP_SECRET_FACEBOOK no Render.",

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

      return res.json({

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

        mensagem: "Não foi possível iniciar a conexão com o Facebook.",

      });

    }

  }

);

// ======================================================

// FACEBOOK - TROCAR CÓDIGO POR TOKEN

// ======================================================

async function trocarCodigoFacebook(code, redirectUri) {

  const response = await axios.get(

    `${GRAPH_URL}/oauth/access_token`,

    {

      params: {

        client_id: META_APP_ID,

        client_secret: META_APP_SECRET_FACEBOOK,

        redirect_uri: redirectUri,

        code,

      },

      timeout: 20000,

    }

  );

  if (!response.data?.access_token) {

    throw new Error("A Meta não retornou o token do Facebook.");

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

        client_secret: META_APP_SECRET_FACEBOOK,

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

// FACEBOOK - CALLBACK

// ======================================================

router.get("/facebook/callback", async (req, res) => {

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

      throw new Error("Código ou state não recebido da Meta.");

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

    const paginas = await buscarPaginasFacebook(tokenUsuario);

    if (!paginas.length) {

      throw new Error(

        "Nenhuma Página encontrada. Verifique o acesso à Página."

      );

    }

    let salvas = 0;

    for (const pagina of paginas) {

      if (!pagina.id || !pagina.access_token) continue;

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

      throw new Error("Não foi possível salvar nenhuma Página.");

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

});

// ======================================================

// ENVIAR MENSAGEM - INSTAGRAM E FACEBOOK

// POST /api/meta/enviar

// ======================================================

router.post("/enviar", autenticar, async (req, res) => {

  try {

    const { conversationId, texto } = req.body || {};

    if (

      !conversationId ||

      typeof conversationId !== "string" ||

      !texto ||

      typeof texto !== "string" ||

      !texto.trim()

    ) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "Informe a conversa e o texto da mensagem.",

      });

    }

    const mensagemTexto = texto.trim();

    if (mensagemTexto.length > 2000) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "A mensagem ultrapassa o limite permitido.",

      });

    }

    const conversaRef = db

      .collection("atendimento_conversas")

      .doc(conversationId);

    const conversaSnapshot = await conversaRef.get();

    if (!conversaSnapshot.exists) {

      return res.status(404).json({

        sucesso: false,

        mensagem: "Conversa não encontrada.",

      });

    }

    const conversa = conversaSnapshot.data() || {};

    const canal = String(conversa.canal || "").toLowerCase();

    if (!["instagram", "facebook"].includes(canal)) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "Esta rota aceita somente Instagram e Facebook.",

      });

    }

    const empresaId = obterEmpresaId(req.usuario);

    if (

      !empresaId ||

      String(conversa.empresaId || "") !== String(empresaId)

    ) {

      return res.status(403).json({

        sucesso: false,

        mensagem: "Você não tem autorização para acessar esta conversa.",

      });

    }

    const tokenId =

      conversa.metaTokenId ||

      `${canal}_${conversa.metaContaId || conversa.pageId || conversa.instagramId}`;

    if (

      !tokenId ||

      tokenId.endsWith("_undefined") ||

      tokenId.endsWith("_null")

    ) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "A conversa não possui uma conta Meta vinculada.",

      });

    }

    const tokenSnapshot = await db

      .collection("integracoes_meta_tokens")

      .doc(tokenId)

      .get();

    if (!tokenSnapshot.exists) {

      return res.status(404).json({

        sucesso: false,

        mensagem: "Token da conta conectada não encontrado. Reconecte o canal.",

      });

    }

    const integracao = tokenSnapshot.data() || {};

    if (

      integracao.tipo !== canal ||

      String(integracao.empresaId || "") !== String(empresaId) ||

      !integracao.accessToken

    ) {

      return res.status(403).json({

        sucesso: false,

        mensagem: "A integração não está autorizada para esta empresa.",

      });

    }

    const destinatario = String(

      conversa.contatoId || ""

    ).trim();

    if (!destinatario) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "Identificador do contato não encontrado.",

      });

    }

    const contaRemetente =

      canal === "instagram"

        ? integracao.instagramId || conversa.instagramId

        : integracao.pageId || conversa.pageId;

    if (!contaRemetente) {

      return res.status(400).json({

        sucesso: false,

        mensagem: "Conta remetente não identificada.",

      });

    }

    const url = `${GRAPH_URL}/${contaRemetente}/messages`;

    const payload = {

      recipient: {

        id: destinatario,

      },

      message: {

        text: mensagemTexto,

      },

    };

    const resposta = await axios.post(url, payload, {

      params: {

        access_token: integracao.accessToken,

      },

      headers: {

        "Content-Type": "application/json",

      },

      timeout: 20000,

    });

    const messageId =

      resposta.data?.message_id ||

      resposta.data?.message?.mid ||

      null;

    const mensagemDocId = messageId

      ? crypto.createHash("sha256").update(messageId).digest("hex")

      : crypto.randomUUID();

    const criadoEm = Timestamp.now();

    const mensagemRef = conversaRef

      .collection("mensagens")

      .doc(mensagemDocId);

    await db.runTransaction(async (transaction) => {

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

      transaction.update(conversaRef, {

        ultimaMensagem: mensagemTexto,

        ultimaDirecao: "enviada",

        atualizadoEm: criadoEm,

        ultimaMensagemId: messageId,

        status: "aberta",

      });

    });

    console.log(`[Meta ${canal}] Mensagem enviada:`, {

      conversationId,

      messageId,

      usuario: req.usuario.uid,

    });

    return res.status(200).json({

      sucesso: true,

      mensagem: "Mensagem enviada pela Meta.",

      messageId,

    });

  } catch (error) {

    const status = error.response?.status || 500;

    const detalhe =

      error.response?.data?.error?.message ||

      error.message ||

      "Erro desconhecido.";

    const codigoMeta =

      error.response?.data?.error?.code || null;

    console.error("[Meta] Erro no envio:", {

      status,

      codigoMeta,

      detalhe,

    });

    return res.status(

      status >= 400 && status < 600 ? status : 500

    ).json({

      sucesso: false,

      mensagem: "Não foi possível enviar a mensagem pelo Instagram/Facebook.",

      detalhe,

      codigoMeta,

    });

  }

});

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

        mensagem: "Esta conta pertence a outra empresa.",

      });

    }

    if (

      canal.conectadoPor &&

      canal.conectadoPor !== req.usuario.uid &&

      !podeAdministrar

    ) {

      return res.status(403).json({

        sucesso: false,

        mensagem: "Você não tem permissão para desconectar esta conta.",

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

  (req, res) => desconectarMeta("instagram", req, res)

);

router.delete(

  "/facebook/:id",

  autenticar,

  (req, res) => desconectarMeta("facebook", req, res)

);

// ======================================================

// EXPORTAÇÃO

// ======================================================

module.exports = router;
