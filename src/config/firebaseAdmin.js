
const path = require("path");
const fs = require("fs");

const {
  initializeApp,
  cert,
  getApps,
} = require("firebase-admin/app");

const {
  getFirestore,
  Timestamp,
} = require("firebase-admin/firestore");

// ========================================
// CONFIGURAÇÃO FIREBASE ADMIN
// ========================================

const caminhoConfigurado =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
  process.env.GOOGLE_APPLICATION_CREDENTIALS;

const caminhoCredenciais = caminhoConfigurado
  ? path.resolve(process.cwd(), caminhoConfigurado)
  : path.resolve(
      __dirname,
      "../../credentials/firebase-service-account.json"
    );

if (!fs.existsSync(caminhoCredenciais)) {
  throw new Error(
    `[Firebase Admin] Arquivo de credenciais não encontrado: ${caminhoCredenciais}`
  );
}

const serviceAccount = require(caminhoCredenciais);

if (!serviceAccount.project_id || !serviceAccount.private_key) {
  throw new Error(
    "[Firebase Admin] Credencial JSON inválida ou incompleta."
  );
}

// ========================================
// INICIALIZAÇÃO
// ========================================

const firebaseApp = getApps().length
  ? getApps()[0]
  : initializeApp({
      credential: cert(serviceAccount),
      projectId:
        process.env.FIREBASE_PROJECT_ID ||
        serviceAccount.project_id,
    });

const db = getFirestore(firebaseApp);

// ========================================
// EXPORTAÇÕES
// ========================================

module.exports = {
  db,
  Timestamp,
  firebaseApp,
};
