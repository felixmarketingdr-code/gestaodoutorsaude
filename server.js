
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

// Webhook oficial da Meta
const whatsappWebhookRoutes = require(
  "./src/routes/whatsappWebhookRoutes"
);

// Envio pela WhatsApp Cloud API oficial
const whatsappRoutes = require(
  "./src/routes/whatsappRoutes"
);

// Conexões adicionais por QR Code
const whatsappSessaoRoutes = require(
  "./src/routes/whatsappSessaoRoutes"
);

// Rota de teste existente
const whatsappTesteRoutes = require(
  "./src/routes/whatsappTesteRoutes"
);

// ========================================
// META - INSTAGRAM E FACEBOOK
// ========================================

const metaAuthRoutes = require(
  "./src/routes/metaAuthRoutes"
);

// ========================================
// APLICAÇÃO
// ========================================

const app = express();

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
    console.warn("Origem inválida ignorada:", valor);
    return null;
  }
}

const origensConfiguradas = [
  "http://localhost:5173",
  "http://localhost:5174",
  ...separarOrigens(process.env.FRONTEND_URL),
  ...separarOrigens(process.env.FRONTEND_URLS),
];

const origensPermitidas = [
  ...new Set(
    origensConfiguradas
      .map(normalizarOrigem)
      .filter(Boolean)
  ),
];

console.log("------------------------------------");
console.log("ORIGENS AUTORIZADAS PELO CORS:");
console.log(origensPermitidas);
console.log("------------------------------------");

// ========================================
// CONFIGURAÇÃO DO CORS
// ========================================

const corsOptions = {
  origin: (origin, callback) => {
    // Permite requisições sem Origin,
    // como chamadas servidor-servidor e webhooks.
    if (!origin) {
      return callback(null, true);
    }

    const origemNormalizada = normalizarOrigem(origin);

    if (
      origemNormalizada &&
      origensPermitidas.includes(origemNormalizada)
    ) {
      return callback(null, true);
    }

    console.error(
      "ORIGEM BLOQUEADA PELO CORS:",
      origin
    );

    const erro = new Error(
      "Origem não autorizada pelo CORS."
    );

    erro.status = 403;

    return callback(erro);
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
  ],

  optionsSuccessStatus: 204,
};

// ========================================
// SEGURANÇA
// ========================================

app.use(helmet());

// ========================================
// CORS
// ========================================

app.use(cors(corsOptions));

// ========================================
// LIMITADOR DE REQUISIÇÕES
// ========================================

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 200,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  })
);

// ========================================
// LEITURA DO CORPO DAS REQUISIÇÕES
// IMPORTANTE PARA O WEBHOOK DA META
// ========================================

app.use(
  express.json({
    limit: "1mb",

    verify: (req, res, buffer) => {
      req.rawBody = Buffer.from(buffer);
    },
  })
);

// ========================================
// ROTAS PRINCIPAIS
// ========================================

// Checkout e pedidos Pagar.me
app.use(
  "/api/checkout",
  checkoutRoutes
);

// Webhook Pagar.me
app.use(
  "/api/webhooks/pagarme",
  webhookRoutes
);

// Usuários
app.use(
  "/api/usuarios",
  usuariosRoutes
);

// Perfis e permissões
app.use(
  "/api/perfis",
  perfisRoutes
);

// ========================================
// WHATSAPP CLOUD API OFICIAL
// ========================================

// Receber mensagens e eventos da Meta
app.use(
  "/api/webhooks/whatsapp",
  whatsappWebhookRoutes
);

// Enviar mensagens pela Cloud API oficial
app.use(
  "/api/whatsapp",
  whatsappRoutes
);

// ========================================
// WHATSAPP POR QR CODE
// ========================================

// Iniciar sessão
// Consultar QR Code e status
// Enviar mensagem pela sessão
// Desconectar sessão

app.use(
  "/api/whatsapp",
  whatsappSessaoRoutes
);

// ========================================
// TESTE DE WHATSAPP EXISTENTE
// ========================================

app.use(
  "/api/whatsapp",
  whatsappTesteRoutes
);

// ========================================
// AUTORIZAÇÃO META
// INSTAGRAM E FACEBOOK
// ========================================

app.use(
  "/api/meta",
  metaAuthRoutes
);

// ========================================
// VERIFICAÇÃO DE FUNCIONAMENTO
// ========================================

app.get("/api/health", (req, res) => {
  return res.status(200).json({
    sucesso: true,
    mensagem:
      "Backend Gestão Doutor Saúde Familiar funcionando.",

    ambiente:
      process.env.NODE_ENV || "development",

    integracoes: {
      whatsappCloudApi: true,
      whatsappQrCode: true,
      instagramOAuth: true,
      facebookOAuth: true,
    },

    data: new Date().toISOString(),
  });
});

// ========================================
// ROTA NÃO ENCONTRADA
// ========================================

app.use((req, res) => {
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
  console.error(
    "Erro no servidor:",
    error
  );

  if (res.headersSent) {
    return next(error);
  }

  const status = error.status || 500;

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

app.listen(PORT, () => {
  console.log("------------------------------------");
  console.log("GESTÃO DOUTOR SAÚDE FAMILIAR");
  console.log("------------------------------------");

  console.log(
    `Servidor iniciado na porta ${PORT}`
  );

  console.log(
    `Ambiente: ${process.env.NODE_ENV || "development"}`
  );

  console.log("------------------------------------");
  console.log("ROTAS DISPONÍVEIS");
  console.log("------------------------------------");

  console.log("Health: /api/health");

  console.log("Checkout: /api/checkout");
  console.log("Webhook Pagar.me: /api/webhooks/pagarme");

  console.log("Usuários: /api/usuarios");
  console.log("Perfis: /api/perfis");

  console.log("------------------------------------");
  console.log("WHATSAPP");
  console.log("------------------------------------");

  console.log(
    "Webhook: /api/webhooks/whatsapp"
  );

  console.log(
    "Enviar Cloud API: /api/whatsapp/enviar"
  );

  console.log(
    "Iniciar QR: /api/whatsapp/sessoes/iniciar"
  );

  console.log(
    "Consultar QR: /api/whatsapp/sessoes/:sessaoId"
  );

  console.log(
    "Enviar QR: /api/whatsapp/sessoes/:sessaoId/enviar"
  );

  console.log(
    "Teste: /api/whatsapp/teste"
  );

  console.log("------------------------------------");
  console.log("META");
  console.log("------------------------------------");

  console.log(
    "Instagram: /api/meta/instagram/autorizar"
  );

  console.log(
    "Instagram callback: /api/meta/instagram/callback"
  );

  console.log(
    "Facebook: /api/meta/facebook/autorizar"
  );

  console.log(
    "Facebook callback: /api/meta/facebook/callback"
  );

  console.log("------------------------------------");
});
