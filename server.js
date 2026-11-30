
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

// ========================================
// ROTAS DO SISTEMA
// ========================================

const checkoutRoutes = require("./src/routes/checkoutRoutes");
const webhookRoutes = require("./src/routes/webhookRoutes");
const usuariosRoutes = require("./src/routes/usuariosRoutes");
const perfisRoutes = require("./src/routes/perfisRoutes");

// ========================================
// WHATSAPP
// ========================================

const whatsappWebhookRoutes = require(
  "./src/routes/whatsappWebhookRoutes"
);

const whatsappSessaoRoutes = require(
  "./src/routes/whatsappSessaoRoutes"
);

const whatsappRoutes = require(
  "./src/routes/whatsappRoutes"
);

const whatsappTesteRoutes = require(
  "./src/routes/whatsappTesteRoutes"
);

// ========================================
// META - INSTAGRAM E FACEBOOK
// ========================================

// Login, autorização, callbacks e desconexão.
const metaAuthRoutes = require(
  "./src/routes/metaAuthRoutes"
);

// Recebimento de mensagens e eventos da Meta.
const metaWebhookRoutes = require(
  "./src/routes/metaWebhookRoutes"
);

// ========================================
// APLICAÇÃO
// ========================================

const app = express();

// O Render termina TLS no proxy e encaminha a requisição ao Node.
// Esta configuração também permite que express-rate-limit identifique
// corretamente o IP original sem gerar erro de proxy não confiável.
app.set("trust proxy", 1);
app.disable("x-powered-by");

const PORT = Number(process.env.PORT || 3001);

// ========================================
// ORIGENS AUTORIZADAS
// ========================================

function separarOrigens(valor) {
  return (valor || "")
    .split(/[,\s]+/)
    .map((url) => url.trim())
    .filter(Boolean);
}

function normalizarOrigem(valor) {
  try {
    return new URL(valor).origin;
  } catch {
    console.warn(
      "[CORS] Origem inválida ignorada:",
      valor
    );

    return null;
  }
}

const origensConfiguradas = [
  "http://localhost:5173",
  "http://localhost:5174",
  ...separarOrigens(process.env.FRONTEND_URL),
  ...separarOrigens(process.env.FRONTEND_URLS),
  ...separarOrigens(process.env.CLIENT_URL),
];

const origensPermitidas = [
  ...new Set(
    origensConfiguradas
      .map(normalizarOrigem)
      .filter(Boolean)
  ),
];

console.log(
  "[CORS] Origens autorizadas:",
  origensPermitidas
);

// ========================================
// CORS
// ========================================

const corsOptions = {
  origin: (origin, callback) => {
    // Webhooks e chamadas servidor-servidor
    // podem não enviar Origin.
    if (!origin) {
      return callback(null, true);
    }

    const origemNormalizada =
      normalizarOrigem(origin);

    if (
      origemNormalizada &&
      origensPermitidas.includes(origemNormalizada)
    ) {
      return callback(null, true);
    }

    console.error(
      "[CORS] Origem bloqueada:",
      origin
    );

    const error = new Error(
      "Origem não autorizada pelo CORS."
    );

    error.status = 403;

    return callback(error);
  },

  methods: [
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "OPTIONS",
  ],

  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "Accept",
    "X-Requested-With",
  ],

  // Não habilite credentials sem necessidade. Se o frontend usar cookies,
  // configure origin explícita e credentials: true nos dois lados.

  optionsSuccessStatus: 204,
};

// ========================================
// MIDDLEWARES
// ========================================

app.use(helmet());

app.use(cors(corsOptions));

// ========================================
// LIMITADOR DE REQUISIÇÕES
// ========================================

// Webhooks não entram no limite geral,
// para evitar bloquear notificações da Meta,
// WhatsApp e Pagar.me.

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 200,
    standardHeaders: "draft-8",
    legacyHeaders: false,

    skip: (req) => {
      return (
        req.path.startsWith("/api/webhooks/")
      );
    },
  })
);

// ========================================
// LEITURA DO CORPO DAS REQUISIÇÕES
// IMPORTANTE PARA ASSINATURA DO WEBHOOK META
// ========================================

app.use(
  express.json({
    limit: "2mb",
    verify: (req, res, buffer) => {
      // A validação X-Hub-Signature-256 exige os bytes originais,
      // antes de o Express transformar o JSON em objeto.
      req.rawBody = Buffer.from(buffer);
    },
  })
);

// ========================================
// ROTAS PRINCIPAIS
// ========================================

app.use(
  "/api/checkout",
  checkoutRoutes
);

app.use(
  "/api/webhooks/pagarme",
  webhookRoutes
);

app.use(
  "/api/usuarios",
  usuariosRoutes
);

app.use(
  "/api/perfis",
  perfisRoutes
);

// ========================================
// WEBHOOK OFICIAL WHATSAPP CLOUD API
// ========================================

app.use(
  "/api/webhooks/whatsapp",
  whatsappWebhookRoutes
);

// ========================================
// WHATSAPP POR QR CODE
// REGISTRAR ANTES DAS ROTAS GENÉRICAS
// ========================================

app.use(
  "/api/whatsapp",
  whatsappSessaoRoutes
);

// ========================================
// WHATSAPP CLOUD API OFICIAL
// ========================================

app.use(
  "/api/whatsapp",
  whatsappRoutes
);

// ========================================
// TESTE WHATSAPP EXISTENTE
// ========================================

app.use(
  "/api/whatsapp",
  whatsappTesteRoutes
);

// ========================================
// WEBHOOK META - INSTAGRAM E FACEBOOK
// ========================================

// URL de callback do webhook:
// GET  /api/webhooks/meta
// POST /api/webhooks/meta

app.use(
  "/api/webhooks/meta",
  metaWebhookRoutes
);

// ========================================
// META - AUTENTICAÇÃO E ENVIO
// ========================================

// Autorização Instagram:
// GET /api/meta/instagram/autorizar
// GET /api/meta/instagram/callback

// Autorização Facebook:
// GET /api/meta/facebook/autorizar
// GET /api/meta/facebook/callback

// Envio de mensagens:
// POST /api/meta/enviar
//
// IMPORTANTE:
// A rota POST /enviar precisa existir
// dentro do metaAuthRoutes.js.

app.use(
  "/api/meta",
  metaAuthRoutes
);

// ========================================
// HEALTH CHECK
// ========================================

// Raiz simples para verificações do Render/navegador.
// A API continua tendo seu health check detalhado em /api/health.
app.get("/", (req, res) => {
  return res.status(200).json({
    sucesso: true,
    servico: "Gestão Doutor Saúde API",
    health: "/api/health",
  });
});

app.get("/api/health", (req, res) => {
  return res.status(200).json({
    sucesso: true,

    mensagem:
      "Backend Gestão Doutor Saúde funcionando.",

    ambiente:
      process.env.NODE_ENV || "development",

    servico: "api",
    plataforma: process.env.RENDER ? "render" : "outro",

    configuracao: {
      whatsappCloudApi:
        Boolean(process.env.WHATSAPP_ACCESS_TOKEN) &&
        Boolean(process.env.WHATSAPP_PHONE_NUMBER_ID),

      whatsappQrCode: true,

      instagramOAuth:
        Boolean(process.env.META_APP_ID) &&
        Boolean(process.env.META_APP_SECRET_FACEBOOK) &&
        Boolean(process.env.META_INSTAGRAM_REDIRECT_URI),

      facebookOAuth:
        Boolean(process.env.META_APP_ID) &&
        Boolean(process.env.META_APP_SECRET_FACEBOOK) &&
        Boolean(process.env.META_FACEBOOK_REDIRECT_URI),

      metaWebhook:
        Boolean(process.env.META_VERIFY_TOKEN) &&
        Boolean(
          process.env.META_APP_SECRET_FACEBOOK ||
          process.env.META_APP_SECRET
        ),
    },

    data: new Date().toISOString(),
  });
});

// ========================================
// ROTA NÃO ENCONTRADA
// ========================================

app.use((req, res) => {
  console.warn(
    `[404] ${req.method} ${req.originalUrl}`
  );

  return res.status(404).json({
    sucesso: false,
    mensagem: "Rota não encontrada.",
    caminho: req.originalUrl,
    metodo: req.method,
  });
});

// ========================================
// TRATAMENTO GLOBAL DE ERROS
// ========================================

app.use((error, req, res, next) => {
  console.error("[SERVER ERROR]", {
    metodo: req.method,
    caminho: req.originalUrl,
    mensagem: error.message,
    stack: error.stack,
  });

  if (res.headersSent) {
    return next(error);
  }

  const status = error.status || error.statusCode || (error instanceof SyntaxError ? 400 : 500);

  return res.status(status).json({
    sucesso: false,

    mensagem:
      status < 500
        ? error.message
        : "Erro interno do servidor.",
  });
});

// ========================================
// INICIALIZAÇÃO
// ========================================

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log("====================================");
  console.log("GESTÃO DOUTOR SAÚDE");
  console.log("====================================");

  console.log(
    `Servidor iniciado na porta ${PORT}`
  );

  console.log(
    `Ambiente: ${process.env.NODE_ENV || "development"}`
  );

  console.log("------------------------------------");
  console.log("ROTAS REGISTRADAS");

  console.log("Health: GET /api/health");

  console.log("Checkout: /api/checkout");

  console.log(
    "Webhook Pagar.me: /api/webhooks/pagarme"
  );

  console.log("Usuários: /api/usuarios");
  console.log("Perfis: /api/perfis");

  console.log("------------------------------------");
  console.log("WHATSAPP");

  console.log(
    "Webhook oficial: /api/webhooks/whatsapp"
  );

  console.log(
    "QR iniciar: POST /api/whatsapp/sessoes/iniciar"
  );

  console.log(
    "QR consultar: GET /api/whatsapp/sessoes/:sessaoId"
  );

  console.log(
    "QR enviar: POST /api/whatsapp/sessoes/:sessaoId/enviar"
  );

  console.log(
    "QR desconectar: DELETE /api/whatsapp/sessoes/:sessaoId"
  );

  console.log(
    "Cloud API enviar: POST /api/whatsapp/enviar"
  );

  console.log(
    "Teste: POST /api/whatsapp/teste"
  );

  console.log("------------------------------------");
  console.log("META - INSTAGRAM E FACEBOOK");

  console.log(
    "Webhook GET: /api/webhooks/meta"
  );

  console.log(
    "Webhook POST: /api/webhooks/meta"
  );

  console.log(
    "Instagram autorizar: GET /api/meta/instagram/autorizar"
  );

  console.log(
    "Instagram callback: GET /api/meta/instagram/callback"
  );

  console.log(
    "Instagram desconectar: DELETE /api/meta/instagram/:id"
  );

  console.log(
    "Facebook autorizar: GET /api/meta/facebook/autorizar"
  );

  console.log(
    "Facebook callback: GET /api/meta/facebook/callback"
  );

  console.log(
    "Facebook desconectar: DELETE /api/meta/facebook/:id"
  );

  console.log(
    "Meta enviar: POST /api/meta/enviar"
  );

  console.log("Meta sincronizar: POST /api/meta/sincronizar");

  console.log("====================================");
});


/* ========================================
   ENCERRAMENTO CONTROLADO (RENDER)
======================================== */

function encerrarServidor(sinal) {
  console.log(`[SERVER] ${sinal} recebido. Encerrando servidor...`);

  server.close((erro) => {
    if (erro) {
      console.error("[SERVER] Erro ao encerrar:", erro);
      process.exit(1);
    }

    console.log("[SERVER] Servidor encerrado corretamente.");
    process.exit(0);
  });

  // Evita que conexões penduradas impeçam o encerramento indefinidamente.
  setTimeout(() => {
    console.error("[SERVER] Encerramento forçado por timeout.");
    process.exit(1);
  }, 10000).unref();
}

process.on("SIGTERM", () => encerrarServidor("SIGTERM"));
process.on("SIGINT", () => encerrarServidor("SIGINT"));
