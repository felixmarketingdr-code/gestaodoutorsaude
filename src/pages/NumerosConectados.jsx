
import { useCallback, useEffect, useState } from "react";

import {
  collection,
  onSnapshot,
} from "firebase/firestore";

import {
  MessageCircle,
  Plus,
  Camera,
  Users,
  ShieldCheck,
  AlertCircle,
  RefreshCw,
  Smartphone,
  QrCode,
  ArrowLeft,
  X,
  LoaderCircle,
  ExternalLink,
  Building2,
  Power,
} from "lucide-react";

import { db } from "../config/firebase";

const API_URL = "https://gestaodoutorsaude.onrender.com";

const DEPARTAMENTOS = [
  { id: "vendas", nome: "Vendas" },
  { id: "exames", nome: "Exames" },
  { id: "agendamentos", nome: "Agendamentos" },
  { id: "atendimento", nome: "Atendimento" },
];

function IconeCanal({ tipo }) {
  if (tipo === "instagram") {
    return <Camera color="#c026d3" size={26} />;
  }

  if (tipo === "facebook") {
    return <Users color="#2563eb" size={26} />;
  }

  return <MessageCircle color="#16a34a" size={26} />;
}

function nomeDepartamento(id) {
  return (
    DEPARTAMENTOS.find((item) => item.id === id)?.nome ||
    "Atendimento"
  );
}

function normalizarTipoCanal(valor) {
  const texto = String(valor || "").trim().toLowerCase();

  if (texto.includes("instagram") || texto === "ig") return "instagram";
  if (texto.includes("facebook") || texto.includes("messenger")) return "facebook";
  if (texto.includes("whatsapp") || texto === "wa" || texto === "whats") return "whatsapp";

  return "";
}

function identificarTipoCanal(canal) {
  return (
    normalizarTipoCanal(canal?.tipo) ||
    normalizarTipoCanal(canal?.canal) ||
    normalizarTipoCanal(canal?.provider) ||
    normalizarTipoCanal(canal?.provedor) ||
    normalizarTipoCanal(canal?.plataforma) ||
    normalizarTipoCanal(canal?.tipoCanal) ||
    normalizarTipoCanal(canal?.id) ||
    (canal?.sessaoId || canal?.telefone || canal?.phoneNumberId || canal?.whatsappBusinessAccountId ? "whatsapp" : "")
  );
}

// Canais desconectados não aparecem na lista de conexões ativas.
// O documento permanece no Firestore para permitir reconexão no mesmo ID.
// O histórico de conversas e mensagens nunca é apagado por esta tela.
function canalEstaDesconectado(canal) {
  return statusNormalizado(canal) === "desconectado";
}

function statusNormalizado(canal) {
  const valores = [
    canal?.status,
    canal?.connectionStatus,
    canal?.conexaoStatus,
    canal?.state,
    canal?.estado,
  ].map((valor) => String(valor || "").trim().toLowerCase());

  if (
    canal?.ativo === false ||
    canal?.active === false ||
    canal?.isActive === false ||
    canal?.connected === false ||
    canal?.isConnected === false ||
    canal?.conectado === false
  ) {
    return "desconectado";
  }
  if (valores.some((valor) => ["desconectado", "disconnected", "close", "closed", "offline", "logout", "logged_out"].includes(valor))) {
    return "desconectado";
  }
  if (valores.some((valor) => ["erro", "error", "failed", "failure"].includes(valor))) {
    return "erro";
  }
  if (
    canal?.connected === true ||
    canal?.isConnected === true ||
    canal?.conectado === true ||
    canal?.ativo === true ||
    canal?.active === true ||
    canal?.isActive === true ||
    valores.some((valor) => ["conectado", "connected", "open", "ready", "authenticated", "online", "ativo", "active"].includes(valor))
  ) {
    return "conectado";
  }
  return "pendente";
}

function canalEstaConectado(canal) {
  return statusNormalizado(canal) === "conectado";
}

// Usa o identificador real da plataforma para não contar a mesma conta
// duas vezes quando ela aparece tanto no Firestore quanto na resposta da API.
function chaveUnicaCanal(canal) {
  const tipo = identificarTipoCanal(canal) || "outro";
  const identificador =
    canal?.pageId ||
    canal?.instagramId ||
    canal?.phoneNumberId ||
    canal?.whatsappBusinessAccountId ||
    canal?.metaId ||
    canal?.sessaoId ||
    canal?.id;

  return `${tipo}:${String(identificador || "").replace(/^(facebook|instagram|whatsapp)_/, "")}`;
}

export default function NumerosConectados({ usuario, onNavigate }) {
  const [canais, setCanais] = useState([]);
  const [canaisApi, setCanaisApi] = useState([]);
  const [atualizandoStatus, setAtualizandoStatus] = useState(false);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");

  const [modalAberto, setModalAberto] = useState(false);
  const [tipoNovo, setTipoNovo] = useState("whatsapp");

  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [departamento, setDepartamento] = useState("atendimento");

  const [conectando, setConectando] = useState(false);
  const [qrCode, setQrCode] = useState("");
  const [sessaoId, setSessaoId] = useState("");
  const [desconectandoId, setDesconectandoId] = useState("");

  // Consulta o backend para confirmar conexões Meta sem expor tokens ao navegador.
  const atualizarStatusMeta = useCallback(async (silencioso = false) => {
    if (!usuario?.uid) return;
    if (!silencioso) setAtualizandoStatus(true);
    try {
      const token = await obterToken();
      const resposta = await fetch(`${API_URL}/api/meta/status`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        cache: "no-store",
      });
      const dados = await resposta.json().catch(() => ({}));
      if (!resposta.ok || dados.sucesso === false) {
        throw new Error(dados.mensagem || dados.erro || `Falha ao consultar status das contas (${resposta.status}).`);
      }
      const listaCanais = Array.isArray(dados.canais)
        ? dados.canais.map((item, index) => ({
            ...item,
            id: item?.id || `${item?.tipo || item?.canal || "meta"}_${item?.metaId || item?.pageId || item?.instagramId || index}`,
          }))
        : Array.isArray(dados.contas)
          ? dados.contas
          : Array.isArray(dados.data?.canais)
            ? dados.data.canais
            : [];
      setCanaisApi(listaCanais);
    } catch (error) {
      console.error("Erro ao consultar /api/meta/status:", error);
      if (!silencioso) setErro(error.message || "Não foi possível atualizar as contas Meta.");
    } finally {
      if (!silencioso) setAtualizandoStatus(false);
    }
  }, [usuario?.uid]);

  // Combina Firestore e backend usando o ID real da conta.
  // A resposta mais recente do backend prevalece para Instagram/Facebook,
  // sem duplicar a mesma conta se os IDs dos documentos forem diferentes.
  const canaisCombinados = (() => {
    const mapa = new Map();

    canais.forEach((canal) => {
      mapa.set(chaveUnicaCanal(canal), canal);
    });

    canaisApi.forEach((canal) => {
      const chave = chaveUnicaCanal(canal);
      const anterior = mapa.get(chave) || {};
      mapa.set(chave, { ...anterior, ...canal, id: canal.id || anterior.id });
    });

    return Array.from(mapa.values());
  })();

  useEffect(() => {
    if (!usuario?.uid) {
      setErro("Usuário não identificado. Faça login novamente.");
      setCarregando(false);
      return undefined;
    }

    const cancelar = onSnapshot(
      collection(db, "atendimento_canais"),
      (snapshot) => {
        const lista = snapshot.docs.map((item) => ({
          ...item.data(),
          id: item.id,
        }));
        setCanais(lista);
        setCarregando(false);
        setErro("");
      },
      (error) => {
        console.error("Erro ao carregar atendimento_canais:", error);
        setErro(error.code === "permission-denied"
          ? "Sem permissão para consultar os canais. Verifique as regras de leitura da coleção atendimento_canais."
          : "Não foi possível carregar os canais conectados.");
        setCarregando(false);
      }
    );

    return () => cancelar();
  }, [usuario?.uid]);

  // Atualiza ao abrir a tela e periodicamente após a autorização OAuth.
  useEffect(() => {
    if (!usuario?.uid) return undefined;
    atualizarStatusMeta(true);
    const intervalo = window.setInterval(() => atualizarStatusMeta(true), 15000);
    return () => window.clearInterval(intervalo);
  }, [usuario?.uid, atualizarStatusMeta]);

  // Processa o retorno OAuth. O backend deve redirecionar para
  // /whatsapp/numeros?meta=instagram_conectado (ou facebook_conectado).
  // Se esta tela for montada em outra rota, força a rota canônica preservando o resultado.
  useEffect(() => {
    const parametros = new URLSearchParams(window.location.search);
    const resultado = parametros.get("meta");

    if (!resultado) return;

    const rotaNumeros = "/whatsapp/numeros";

    if (window.location.pathname !== rotaNumeros) {
      const query = parametros.toString();
      window.location.replace(`${rotaNumeros}${query ? `?${query}` : ""}`);
      return;
    }

    const mensagens = {
      instagram_conectado: "Instagram autorizado pela Meta. Atualizando a lista de contas conectadas.",
      instagram_parcial: "Instagram autorizado, mas a inscrição do webhook precisa ser concluída.",
      instagram_erro: "A Meta não concluiu a conexão do Instagram. Verifique os logs do backend.",
      facebook_conectado: "Facebook autorizado pela Meta. Atualizando a lista de contas conectadas.",
      facebook_parcial: "Facebook autorizado parcialmente. Confira a inscrição do webhook da Página.",
      facebook_erro: "A Meta não concluiu a conexão do Facebook. Verifique os logs do backend.",
    };

    if (mensagens[resultado]) {
      if (resultado.endsWith("_conectado") || resultado.endsWith("_parcial")) {
        setSucesso(mensagens[resultado]);
        setErro("");
      } else {
        setErro(mensagens[resultado]);
        setSucesso("");
      }
    }

    // Remove somente o parâmetro OAuth depois de processá-lo.
    // A assinatura onSnapshot continua ativa e atualiza os canais em tempo real.
    parametros.delete("meta");
    const novaQuery = parametros.toString();
    const novaUrl = `${rotaNumeros}${novaQuery ? `?${novaQuery}` : ""}${window.location.hash}`;
    window.history.replaceState({}, document.title, novaUrl);
    atualizarStatusMeta(true);
  }, [atualizarStatusMeta]);

  // Confirma visualmente a conexão somente quando o canal correto
  // realmente aparece como conectado no Firestore.
  useEffect(() => {
    const conectadoInstagram = canais.some(
      (canal) => identificarTipoCanal(canal) === "instagram" &&
        canalEstaConectado(canal) &&
        String(canal.instagramId || canal.metaId || canal.id).replace(/^instagram_/, "") === "484881474717572"
    );

    const conectadoFacebook = canais.some(
      (canal) => identificarTipoCanal(canal) === "facebook" &&
        canalEstaConectado(canal) &&
        String(canal.pageId || canal.metaId || canal.id).replace(/^facebook_/, "") === "104687245201010"
    );

    if (conectadoInstagram || conectadoFacebook) {
      setErro("");
    }
  }, [canais, canaisApi]);

  function abrirModal(tipo) {
    setTipoNovo(tipo);
    setNome("");
    setTelefone("");
    setDepartamento("atendimento");
    setQrCode("");
    setSessaoId("");
    setErro("");
    setSucesso("");
    setModalAberto(true);
  }

  function fecharModal() {
    if (conectando) return;

    setModalAberto(false);
    setQrCode("");
    setSessaoId("");
  }

  async function obterToken() {
    const { getAuth } = await import("firebase/auth");

    const auth = getAuth();
    const usuarioAtual = auth.currentUser;

    if (!usuarioAtual) {
      throw new Error("Sua sessão expirou. Entre novamente.");
    }

    return usuarioAtual.getIdToken();
  }

  async function iniciarWhatsApp() {
    if (!nome.trim()) {
      setErro("Informe o nome deste número.");
      return;
    }

    if (!telefone.trim()) {
      setErro("Informe o número de WhatsApp.");
      return;
    }

    if (!usuario?.uid) {
      setErro("Usuário não identificado.");
      return;
    }

    setConectando(true);
    setErro("");
    setSucesso("");
    setQrCode("");

    try {
      const token = await obterToken();

      const resposta = await fetch(
        `${API_URL}/api/whatsapp/sessoes/iniciar`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            nome,
            telefone,
            departamento,
            criadoPor: usuario.uid,
          }),
        }
      );

      const dados = await resposta.json().catch(() => ({}));

      if (!resposta.ok) {
        throw new Error(
          dados.erro ||
          dados.message ||
          `Erro ao iniciar conexão (${resposta.status}).`
        );
      }

      if (dados.qrCode) {
        setQrCode(dados.qrCode);
      }

      if (dados.sessaoId) {
        setSessaoId(dados.sessaoId);
      }

      if (!dados.qrCode) {
        setSucesso(
          dados.mensagem ||
          "Solicitação enviada. Aguardando geração do QR Code."
        );
      }
    } catch (error) {
      console.error("Erro ao iniciar WhatsApp:", error);
      setErro(error.message || "Não foi possível iniciar a conexão.");
    } finally {
      setConectando(false);
    }
  }

  async function desconectarCanal(canal) {
    if (!canal?.id) return;

    const tipo = identificarTipoCanal(canal);
    const ehSessaoQr =
      tipo === "whatsapp" &&
      (canal.provedor === "WhatsApp Web - Baileys" ||
        canal.provider === "WhatsApp Web - Baileys" ||
        canal.sessaoId);

    if (!ehSessaoQr && !["instagram", "facebook"].includes(tipo)) {
      setErro("Não foi possível identificar o tipo desta conexão.");
      return;
    }

    const identificador =
      tipo === "instagram"
        ? canal.metaId || canal.instagramId || canal.id.replace(/^instagram_/, "")
        : tipo === "facebook"
          ? canal.metaId || canal.pageId || canal.id.replace(/^facebook_/, "")
          : canal.sessaoId || canal.id;

    const nomeCanal = canal.nome || canal.telefone || "esta conta";
    const confirmar = window.confirm(
      `Deseja desconectar ${nomeCanal}? A conta sairá da lista de canais ativos. O histórico das conversas e mensagens será preservado.`
    );
    if (!confirmar) return;

    setDesconectandoId(canal.id);
    setErro("");
    setSucesso("");

    try {
      const token = await obterToken();
      const endpoint = ehSessaoQr
        ? `${API_URL}/api/whatsapp/sessoes/${encodeURIComponent(identificador)}`
        : `${API_URL}/api/meta/${tipo}/${encodeURIComponent(identificador)}`;

      const resposta = await fetch(endpoint, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
      });

      const dados = await resposta.json().catch(() => ({}));
      if (!resposta.ok || dados.sucesso === false) {
        throw new Error(
          dados.erro || dados.message || dados.mensagem ||
          `Não foi possível desconectar (${resposta.status}).`
        );
      }

      setSucesso(
        dados.mensagem ||
        (tipo === "whatsapp"
          ? "WhatsApp desconectado. O canal saiu da lista de conexões ativas."
          : tipo === "instagram"
            ? "Direct do Instagram desconectado. O histórico das conversas foi preservado."
            : "Messenger do Facebook desconectado. O histórico das conversas foi preservado.")
      );
    } catch (error) {
      console.error("Erro ao desconectar canal:", error);
      setErro(error.message || "Falha ao desconectar o canal.");
    } finally {
      setDesconectandoId("");
    }
  }

  async function conectarRedeSocial(tipo) {
    if (!["instagram", "facebook"].includes(tipo)) {
      setErro("Tipo de conexão inválido.");
      return;
    }

    setConectando(true);
    setErro("");
    setSucesso("");

    console.info(`[META] Iniciando autorização: ${tipo}`);

    try {
      const token = await obterToken();

      if (!token) {
        throw new Error("Não foi possível obter a sessão de autenticação. Entre novamente.");
      }

      const endpoint =
        tipo === "instagram"
          ? "/api/meta/instagram/autorizar"
          : "/api/meta/facebook/autorizar";

      const resposta = await fetch(`${API_URL}${endpoint}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
        },
        cache: "no-store",
      });

      const dados = await resposta.json().catch(() => ({}));

      console.info("[META] Resposta do backend:", {
        tipo,
        status: resposta.status,
        sucesso: dados.sucesso,
        possuiUrl: Boolean(dados.urlAutorizacao || dados.url),
      });

      if (!resposta.ok || dados.sucesso === false) {
        throw new Error(
          dados.mensagem ||
            dados.erro ||
            dados.message ||
            `O servidor recusou a autorização (${resposta.status}).`
        );
      }

      const urlRecebida = dados.urlAutorizacao || dados.url;

      if (typeof urlRecebida !== "string" || !urlRecebida.trim()) {
        throw new Error("O backend não retornou a URL de autorização da Meta.");
      }

      let urlAutorizacao;

      try {
        urlAutorizacao = new URL(urlRecebida);
      } catch {
        throw new Error("O backend retornou uma URL de autorização inválida.");
      }

      const hostsPermitidos = [
        "facebook.com",
        "www.facebook.com",
        "instagram.com",
        "www.instagram.com",
      ];

      if (
        urlAutorizacao.protocol !== "https:" ||
        !hostsPermitidos.includes(urlAutorizacao.hostname)
      ) {
        console.error("[META] Host de autorização não permitido:", urlAutorizacao.hostname);
        throw new Error("A URL retornada não pertence ao serviço oficial da Meta.");
      }

      console.info("[META] Redirecionando para a autorização oficial:", {
        tipo,
        host: urlAutorizacao.hostname,
      });

      // A navegação só acontece depois de receber e validar a URL do backend.
      window.location.assign(urlAutorizacao.toString());
    } catch (error) {
      console.error(`[META] Erro ao iniciar autorização (${tipo}):`, error);
      setErro(error.message || "Não foi possível iniciar a conexão com a Meta.");
      setConectando(false);
    }
  }

  // Mantém canais pendentes visíveis, mas remove da tela os
  // canais explicitamente desconectados/inativos.
  const canaisVisiveis = canaisCombinados.filter(
    (canal) => !canalEstaDesconectado(canal)
  );

  // Os indicadores contam somente conexões efetivamente ativas.
  const canaisConectados = canaisCombinados.filter(canalEstaConectado);

  const totalWhatsApp = canaisConectados.filter(
    (canal) => identificarTipoCanal(canal) === "whatsapp"
  ).length;

  const totalInstagram = canaisConectados.filter(
    (canal) => identificarTipoCanal(canal) === "instagram"
  ).length;

  const totalFacebook = canaisConectados.filter(
    (canal) => identificarTipoCanal(canal) === "facebook"
  ).length;

  return (
    <section style={pagina}>
      <header style={topo}>
        <div>
          <h1 style={titulo}>Números e canais conectados</h1>

          <p style={subtitulo}>
            Gerencie os números de WhatsApp e as contas sociais
            que recebem mensagens na Central de Conversas.
          </p>
        </div>

        <button
          type="button"
          style={botaoSecundario}
          onClick={() => onNavigate?.("/whatsapp")}
        >
          <ArrowLeft size={17} />
          Voltar às conversas
        </button>
      </header>

      {erro && (
        <div style={erroStyle}>
          <AlertCircle size={19} />
          <span>{erro}</span>
        </div>
      )}

      {sucesso && (
        <div style={sucessoStyle}>
          <ShieldCheck size={19} />
          <span>{sucesso}</span>
        </div>
      )}

      <div style={resumoGrid}>
        <Resumo
          icone={<MessageCircle size={23} color="#16a34a" />}
          nome="WhatsApp"
          total={totalWhatsApp}
        />

        <Resumo
          icone={<Camera size={23} color="#c026d3" />}
          nome="Instagram"
          total={totalInstagram}
        />

        <Resumo
          icone={<Users size={23} color="#2563eb" />}
          nome="Facebook"
          total={totalFacebook}
        />
      </div>

      <div style={secaoCabecalho}>
        <div>
          <h2 style={tituloSecao}>Adicionar canal</h2>
          <p style={subtitulo}>
            Escolha o canal que deseja conectar à central.
          </p>
        </div>
      </div>

      <div style={acoesGrid}>
        <button
          type="button"
          style={acaoCard}
          onClick={() => abrirModal("whatsapp")}
        >
          <div style={iconeVerde}>
            <Smartphone size={25} />
          </div>

          <strong>Conectar WhatsApp</strong>

          <span>
            Adicione um telefone e solicite o QR Code de conexão.
          </span>

          <small>
            <Plus size={15} /> Adicionar número
          </small>
        </button>

        <button
          type="button"
          style={acaoCard}
          onClick={() => conectarRedeSocial("instagram")}
          disabled={conectando}
        >
          <div style={iconeRosa}>
            <Camera size={25} />
          </div>

          <strong>Conectar Instagram</strong>

          <span>
            Autorize uma conta profissional pela Meta.
          </span>

          <small>
            {conectando ? <LoaderCircle size={15} /> : <ExternalLink size={15} />}
            {conectando ? "Abrindo autorização..." : "Autorizar conta"}
          </small>
        </button>

        <button
          type="button"
          style={acaoCard}
          onClick={() => conectarRedeSocial("facebook")}
          disabled={conectando}
        >
          <div style={iconeAzul}>
            <Users size={25} />
          </div>

          <strong>Conectar Facebook</strong>

          <span>
            Autorize uma Página do Facebook pela Meta.
          </span>

          <small>
            {conectando ? <LoaderCircle size={15} /> : <ExternalLink size={15} />}
            {conectando ? "Abrindo autorização..." : "Autorizar página"}
          </small>
        </button>
      </div>

      <div style={secaoCabecalho}>
        <div>
          <h2 style={tituloSecao}>Canais cadastrados</h2>
          <p style={subtitulo}>
            Contas ativas por plataforma. Contas desconectadas permanecem cadastradas, mas não entram na contagem.
          </p>
        </div>
        <button type="button" style={botaoSecundario}
          onClick={() => atualizarStatusMeta(false)} disabled={atualizandoStatus}>
          <RefreshCw size={16} />
          {atualizandoStatus ? "Atualizando..." : "Atualizar contas"}
        </button>
      </div>

      {carregando ? (
        <div style={carregandoStyle}>
          <LoaderCircle size={21} />
          Carregando canais...
        </div>
      ) : (
        <div style={listaGrid}>
          {canaisVisiveis.map((canal) => {
            const tipoCanal = identificarTipoCanal(canal);
            const provedorCanal = canal.provider || canal.provedor || "Canal de atendimento";
            const ehWhatsAppQr =
              tipoCanal === "whatsapp" &&
              (provedorCanal === "WhatsApp Web - Baileys" || canal.sessaoId);

            return (
            <article key={String(canal.id || chaveUnicaCanal(canal))} style={canalCard}>
              <div style={canalTopo}>
                <IconeCanal tipo={tipoCanal} />

                <span
                  style={
                    statusNormalizado(canal) === "conectado"
                      ? statusConectado
                      : statusNormalizado(canal) === "desconectado"
                        ? statusDesconectado
                        : statusNormalizado(canal) === "erro"
                          ? statusErro
                          : statusPendente
                  }
                >
                  {statusNormalizado(canal) === "conectado"
                    ? "Conectado"
                    : statusNormalizado(canal) === "desconectado"
                      ? "Desconectado"
                      : statusNormalizado(canal) === "erro"
                        ? "Erro"
                        : "Pendente"}
                </span>
              </div>

              <h3 style={canalTitulo}>
                {tipoCanal === "instagram"
                  ? "Direct do Instagram"
                  : tipoCanal === "facebook"
                    ? "Messenger do Facebook"
                    : canal.nome || "Canal sem nome"}
              </h3>

              <p style={identificador}>
                {tipoCanal === "instagram"
                  ? canal.nome || canal.identificador || "@doutordetodos"
                  : tipoCanal === "facebook"
                    ? canal.nome || canal.identificador || "Doutor de todos"
                    : canal.identificador || canal.telefone || "Sem identificador"}
              </p>

              <p style={textoSecundario}>
                {tipoCanal === "instagram"
                  ? "Direct • Instagram"
                  : tipoCanal === "facebook"
                    ? "Messenger • Facebook"
                    : provedorCanal}
              </p>

              <div style={departamentoTag}>
                <Building2 size={15} />
                {nomeDepartamento(canal.departamento)}
              </div>

              {(tipoCanal === "instagram" || tipoCanal === "facebook") && canalEstaConectado(canal) && canal.webhookInscrito !== true && (
                <p style={observacao}>Conta autorizada. Webhook pendente: {canal.webhookErro || "aguardando configuração/validação na Meta"}</p>
              )}

              {(ehWhatsAppQr || tipoCanal === "instagram" || tipoCanal === "facebook") &&
                canal.status !== "desconectado" &&
                canal.ativo !== false && (
                  <div style={acoesCanal}>
                    <button
                      type="button"
                      style={botaoDesconectar}
                      onClick={() => desconectarCanal(canal)}
                      disabled={desconectandoId === canal.id}
                    >
                      {desconectandoId === canal.id ? (
                        <LoaderCircle size={15} />
                      ) : (
                        <Power size={15} />
                      )}
                      {desconectandoId === canal.id ? "Desconectando..." : "Desconectar"}
                    </button>
                  </div>
                )}

              {canal.observacao && (
                <p style={observacao}>{canal.observacao}</p>
              )}
            </article>
            );
          })}

          {canaisVisiveis.length === 0 && (
            <div style={vazio}>
              <MessageCircle size={30} color="#94a3b8" />

              <strong>Nenhum canal cadastrado</strong>

              <span>
                Utilize as opções acima para adicionar seus canais.
              </span>
            </div>
          )}
        </div>
      )}

      <div style={aviso}>
        <ShieldCheck size={20} />

        <div>
          <strong>Segurança das contas</strong>

          <p>
            Não informe senhas pessoais do Instagram ou Facebook
            neste sistema. A conexão deve ser feita pela autorização
            oficial da Meta. Tokens e credenciais devem permanecer
            protegidos no backend.
          </p>
        </div>
      </div>

      {modalAberto && (
        <div style={modalFundo}>
          <div style={modal}>
            <div style={modalTopo}>
              <div>
                <h2 style={modalTitulo}>
                  Conectar número de WhatsApp
                </h2>

                <p style={subtitulo}>
                  Cadastre o telefone e escolha o departamento.
                </p>
              </div>

              <button
                type="button"
                onClick={fecharModal}
                style={botaoFechar}
                disabled={conectando}
              >
                <X size={21} />
              </button>
            </div>

            <label style={label}>
              Nome do número
            </label>

            <input
              value={nome}
              onChange={(event) => setNome(event.target.value)}
              placeholder="Ex.: WhatsApp do setor de exames"
              style={campo}
            />

            <label style={label}>
              Número de WhatsApp
            </label>

            <input
              value={telefone}
              onChange={(event) => setTelefone(event.target.value)}
              placeholder="Ex.: +55 11 99999-9999"
              style={campo}
            />

            <label style={label}>
              Departamento responsável
            </label>

            <select
              value={departamento}
              onChange={(event) => setDepartamento(event.target.value)}
              style={campo}
            >
              {DEPARTAMENTOS.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.nome}
                </option>
              ))}
            </select>

            {erro && (
              <div style={erroStyle}>
                <AlertCircle size={18} />
                {erro}
              </div>
            )}

            {qrCode && (
              <div style={qrContainer}>
                <h3>Leia o QR Code pelo WhatsApp</h3>

                <p style={textoSecundario}>
                  No telefone, abra Dispositivos conectados e
                  selecione Conectar dispositivo.
                </p>

                <img
                  src={
                    qrCode.startsWith("data:") ||
                    qrCode.startsWith("https://")
                      ? qrCode
                      : `data:image/png;base64,${qrCode}`
                  }
                  alt="QR Code para conectar WhatsApp"
                  style={qrImagem}
                />

                {sessaoId && (
                  <small style={textoSecundario}>
                    Sessão: {sessaoId}
                  </small>
                )}
              </div>
            )}

            <div style={modalAcoes}>
              <button
                type="button"
                style={botaoSecundario}
                onClick={fecharModal}
                disabled={conectando}
              >
                Fechar
              </button>

              <button
                type="button"
                style={botaoPrimario}
                onClick={iniciarWhatsApp}
                disabled={conectando || Boolean(qrCode)}
              >
                {conectando ? (
                  <RefreshCw size={17} />
                ) : (
                  <QrCode size={17} />
                )}

                {conectando
                  ? "Conectando..."
                  : qrCode
                    ? "QR Code gerado"
                    : "Gerar QR Code"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function Resumo({ icone, nome, total }) {
  return (
    <div style={resumoCard}>
      {icone}

      <div>
        <strong style={resumoNumero}>{total}</strong>
        <span style={resumoNome}>{nome}</span>
      </div>
    </div>
  );
}

// ==========================================
// ESTILOS
// ==========================================

const pagina = {
  padding: 24,
  minHeight: "calc(100vh - 90px)",
  background: "#f8fafc",
};

const topo = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 16,
  flexWrap: "wrap",
  marginBottom: 25,
};

const titulo = {
  fontSize: 25,
  fontWeight: 750,
  color: "#0f172a",
  margin: 0,
};

const subtitulo = {
  color: "#64748b",
  fontSize: 13,
  lineHeight: 1.6,
  margin: "6px 0 0",
};

const tituloSecao = {
  color: "#0f172a",
  fontSize: 19,
  margin: 0,
};

const secaoCabecalho = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 12,
  flexWrap: "wrap",
  margin: "28px 0 15px",
};

const resumoGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
  gap: 14,
};

const resumoCard = {
  display: "flex",
  alignItems: "center",
  gap: 14,
  background: "#fff",
  border: "1px solid #e2e8f0",
  borderRadius: 13,
  padding: 18,
};

const resumoNumero = {
  display: "block",
  fontSize: 23,
  color: "#0f172a",
};

const resumoNome = {
  display: "block",
  color: "#64748b",
  fontSize: 13,
};

const acoesGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))",
  gap: 16,
};

const acaoCard = {
  display: "flex",
  flexDirection: "column",
  alignItems: "flex-start",
  textAlign: "left",
  gap: 11,
  background: "#fff",
  border: "1px solid #e2e8f0",
  borderRadius: 14,
  padding: 20,
  cursor: "pointer",
  color: "#0f172a",
};

const iconeVerde = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 46,
  height: 46,
  borderRadius: 12,
  background: "#dcfce7",
  color: "#15803d",
};

const iconeRosa = {
  ...iconeVerde,
  background: "#fce7f3",
  color: "#c026d3",
};

const iconeAzul = {
  ...iconeVerde,
  background: "#dbeafe",
  color: "#2563eb",
};

const listaGrid = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))",
  gap: 15,
};

const canalCard = {
  background: "#fff",
  border: "1px solid #e2e8f0",
  borderRadius: 13,
  padding: 19,
  minWidth: 0,
};

const canalTopo = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: 17,
};

const canalTitulo = {
  fontSize: 17,
  color: "#0f172a",
  margin: "0 0 9px",
};

const identificador = {
  color: "#0f172a",
  fontSize: 15,
  fontWeight: 700,
  overflowWrap: "anywhere",
};

const textoSecundario = {
  color: "#64748b",
  fontSize: 13,
  lineHeight: 1.5,
};

const statusConectado = {
  background: "#dcfce7",
  color: "#166534",
  borderRadius: 20,
  padding: "5px 10px",
  fontSize: 12,
  fontWeight: 600,
};

const statusPendente = {
  background: "#fef3c7",
  color: "#92400e",
  borderRadius: 20,
  padding: "5px 10px",
  fontSize: 12,
  fontWeight: 600,
};

const departamentoTag = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  color: "#1d4ed8",
  background: "#eff6ff",
  borderRadius: 8,
  padding: "6px 9px",
  fontSize: 12,
  marginTop: 8,
};

const observacao = {
  color: "#64748b",
  fontSize: 12,
  lineHeight: 1.5,
  marginTop: 13,
};

const vazio = {
  gridColumn: "1 / -1",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 10,
  background: "#fff",
  border: "1px dashed #cbd5e1",
  borderRadius: 13,
  padding: 35,
  color: "#64748b",
};

const carregandoStyle = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: 25,
  color: "#64748b",
};

const aviso = {
  display: "flex",
  alignItems: "flex-start",
  gap: 12,
  background: "#eff6ff",
  border: "1px solid #bfdbfe",
  color: "#1e40af",
  borderRadius: 11,
  padding: 15,
  marginTop: 23,
};

const erroStyle = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  color: "#b91c1c",
  background: "#fef2f2",
  border: "1px solid #fecaca",
  borderRadius: 9,
  padding: 12,
  marginBottom: 15,
  fontSize: 13,
};

const sucessoStyle = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  color: "#166534",
  background: "#f0fdf4",
  border: "1px solid #bbf7d0",
  borderRadius: 9,
  padding: 12,
  marginBottom: 15,
  fontSize: 13,
};

const botaoPrimario = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  border: 0,
  borderRadius: 9,
  padding: "11px 15px",
  background: "#2563eb",
  color: "#fff",
  cursor: "pointer",
  fontWeight: 650,
};

const botaoSecundario = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  border: "1px solid #cbd5e1",
  borderRadius: 9,
  padding: "10px 14px",
  background: "#fff",
  color: "#334155",
  cursor: "pointer",
  fontWeight: 600,
};

const modalFundo = {
  position: "fixed",
  inset: 0,
  zIndex: 9999,
  background: "rgba(15, 23, 42, 0.55)",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 15,
};

const modal = {
  width: "100%",
  maxWidth: 480,
  maxHeight: "90vh",
  overflowY: "auto",
  background: "#fff",
  borderRadius: 16,
  padding: 23,
  boxShadow: "0 20px 60px rgba(0,0,0,.2)",
};

const modalTopo = {
  display: "flex",
  alignItems: "flex-start",
  justifyContent: "space-between",
  gap: 12,
  marginBottom: 20,
};

const modalTitulo = {
  color: "#0f172a",
  fontSize: 20,
  margin: 0,
};

const botaoFechar = {
  border: 0,
  background: "transparent",
  color: "#64748b",
  cursor: "pointer",
};

const label = {
  display: "block",
  color: "#334155",
  fontSize: 13,
  fontWeight: 650,
  margin: "14px 0 7px",
};

const campo = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  border: "1px solid #cbd5e1",
  borderRadius: 9,
  padding: "11px 12px",
  outline: "none",
  background: "#fff",
  color: "#0f172a",
  fontSize: 14,
};

const modalAcoes = {
  display: "flex",
  justifyContent: "flex-end",
  gap: 9,
  marginTop: 22,
  flexWrap: "wrap",
};

const qrContainer = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  textAlign: "center",
  gap: 10,
  background: "#f8fafc",
  border: "1px solid #e2e8f0",
  borderRadius: 12,
  padding: 17,
  marginTop: 20,
};

const qrImagem = {
  width: 220,
  height: 220,
  objectFit: "contain",
  background: "#fff",
  borderRadius: 8,
};



const statusErro = {
  background: "#fee2e2",
  color: "#991b1b",
  borderRadius: 20,
  padding: "5px 10px",
  fontSize: 12,
  fontWeight: 600,
};

const statusDesconectado = {
  background: "#f1f5f9",
  color: "#475569",
  borderRadius: 20,
  padding: "5px 10px",
  fontSize: 12,
  fontWeight: 600,
};

const acoesCanal = {
  display: "flex",
  marginTop: 13,
};

const botaoDesconectar = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
  border: "1px solid #fecaca",
  borderRadius: 8,
  padding: "8px 11px",
  background: "#fff",
  color: "#b91c1c",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 600,
};
