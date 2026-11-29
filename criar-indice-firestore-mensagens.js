
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const raiz = __dirname;
const arquivoIndices = path.join(raiz, "firestore.indexes.json");
const arquivoFirebase = path.join(raiz, "firebase.json");

console.log("\n======================================");
console.log(" DOUTOR SAÚDE - ÍNDICE FIRESTORE");
console.log("======================================\n");

// 1. Verifica se está na pasta correta
if (!fs.existsSync(arquivoFirebase)) {
  console.error("ERRO: firebase.json não encontrado.");
  console.error("Coloque este script na raiz do projeto Firebase.");
  process.exit(1);
}

// 2. Lê os índices existentes para não apagar nenhum
let configuracao = {
  indexes: [],
  fieldOverrides: []
};

if (fs.existsSync(arquivoIndices)) {
  try {
    configuracao = JSON.parse(
      fs.readFileSync(arquivoIndices, "utf8")
    );
  } catch (erro) {
    console.error("Erro ao ler firestore.indexes.json:", erro.message);
    process.exit(1);
  }
}

if (!Array.isArray(configuracao.indexes)) {
  configuracao.indexes = [];
}

if (!Array.isArray(configuracao.fieldOverrides)) {
  configuracao.fieldOverrides = [];
}

// 3. Verifica se o índice já existe
const jaExiste = configuracao.indexes.some((indice) => {
  if (indice.collectionGroup !== "mensagens") return false;
  if (indice.queryScope !== "COLLECTION_GROUP") return false;

  return (
    Array.isArray(indice.fields) &&
    indice.fields.some(
      (campo) =>
        campo.fieldPath === "metaMessageId" &&
        campo.order === "ASCENDING"
    ) &&
    indice.fields.length === 1
  );
});

if (jaExiste) {
  console.log("O índice já está configurado no arquivo.");
} else {
  // 4. Adiciona o índice necessário
  configuracao.indexes.push({
    collectionGroup: "mensagens",
    queryScope: "COLLECTION_GROUP",
    fields: [
      {
        fieldPath: "metaMessageId",
        order: "ASCENDING"
      }
    ]
  });

  console.log("Índice de mensagens adicionado.");
}

// 5. Salva sem remover os índices anteriores
fs.writeFileSync(
  arquivoIndices,
  JSON.stringify(configuracao, null, 2) + "\n",
  "utf8"
);

console.log("Arquivo firestore.indexes.json atualizado.");

// 6. Publica os índices no Firebase
console.log("\nPublicando índices no Firestore...\n");

const resultado = spawnSync(
  "firebase",
  ["deploy", "--only", "firestore:indexes"],
  {
    cwd: raiz,
    stdio: "inherit",
    shell: process.platform === "win32"
  }
);

if (resultado.error) {
  console.error("\nNão foi possível executar o Firebase CLI.");
  console.error("Instale com: npm install -g firebase-tools");
  process.exit(1);
}

if (resultado.status !== 0) {
  console.error("\nA publicação não foi concluída.");
  console.error("Verifique o login e o projeto Firebase selecionado.");
  process.exit(resultado.status || 1);
}

console.log("\n======================================");
console.log(" ÍNDICES ENVIADOS AO FIREBASE");
console.log("======================================");
console.log("Aguarde o Firestore concluir a criação.");
