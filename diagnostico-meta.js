
const BASE_URL =
  process.env.API_URL || "http://localhost:3000";

const ROTAS = {
  facebook: "/api/meta/facebook/autorizar",
  instagram: "/api/meta/instagram/autorizar",
};

async function testarRota(nome, caminho) {
  console.log(`\n===== ${nome.toUpperCase()} =====`);

  try {
    const resposta = await fetch(`${BASE_URL}${caminho}`, {
      method: "GET",
      redirect: "manual",
    });

    console.log("URL:", `${BASE_URL}${caminho}`);
    console.log("STATUS:", resposta.status);
    console.log(
      "REDIRECIONAMENTO:",
      resposta.headers.get("location") || "Nenhum"
    );

    const corpo = await resposta.text();

    console.log("RESPOSTA:", corpo.slice(0, 1200));

    if (resposta.status === 404) {
      console.log("RESULTADO: ROTA NÃO REGISTRADA.");
    } else if ([301, 302, 303, 307, 308].includes(resposta.status)) {
      console.log("RESULTADO: REDIRECIONAMENTO DETECTADO.");
    } else if ([401, 403].includes(resposta.status)) {
      console.log(
        "RESULTADO: ROTA EXISTE, MAS EXIGE AUTENTICAÇÃO."
      );
    } else {
      console.log("RESULTADO: RESPOSTA RECEBIDA.");
    }
  } catch (erro) {
    console.log("ERRO DE CONEXÃO:", erro.message);
  }
}

async function executar() {
  console.log("===== DIAGNÓSTICO META - DOUTOR SAÚDE =====");
  console.log("SERVIDOR:", BASE_URL);

  await testarRota("Facebook", ROTAS.facebook);
  await testarRota("Instagram", ROTAS.instagram);

  console.log("\n===== FIM DO DIAGNÓSTICO =====");
}

executar();
