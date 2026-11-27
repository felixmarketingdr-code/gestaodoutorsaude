
const path = require("path");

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

const caminhoCredenciais = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
  ? path.resolve(process.env.FIREBASE_SERVICE_ACCOUNT_PATH)
  : path.resolve(
      __dirname,
      "../../credentials/firebase-service-account.json"
    );

const serviceAccount = require(caminhoCredenciais);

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
