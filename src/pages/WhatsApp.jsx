
import { useEffect, useMemo, useRef, useState } from "react";

import {
  collection,
  onSnapshot,
  doc,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore";

import { getAuth } from "firebase/auth";

import {
  MessageCircle,
  Search,
  Phone,
  Camera,
  Users,
  RefreshCw,
  AlertCircle,
  ArrowLeft,
  Image,
  FileText,
  Mic,
  MapPin,
  Send,
  CalendarCheck,
  FlaskConical,
  ShoppingBag,
  Headset,
  Inbox,
  ArrowRightLeft,
  X,
  Check,
  CheckCheck,
  Smile,
  Paperclip,
  ExternalLink,
} from "lucide-react";

import { db } from "../config/firebase";

// ==========================================
// CONFIGURAÇÕES
// ==========================================

const API_URL = "https://gestaodoutorsaude.onrender.com";

const CANAIS = [
  { id: "todos", nome: "Todos" },
  { id: "whatsapp", nome: "WhatsApp" },
  { id: "instagram", nome: "Instagram" },
  { id: "facebook", nome: "Facebook" },
];

const DEPARTAMENTOS = [
  { id: "todos", nome: "Geral", icone: Inbox },
  { id: "vendas", nome: "Vendas", icone: ShoppingBag },
  { id: "exames", nome: "Exames", icone: FlaskConical },
  { id: "agendamentos", nome: "Agendamentos", icone: CalendarCheck },
  { id: "atendimento", nome: "Atendimento", icone: Headset },
];

function normalizarDepartamento(valor) {
  const texto = String(valor || "atendimento")
    .trim()
    .toLowerCase();

  const equivalencias = {
    "venda": "vendas",
    "vendas": "vendas",
    "exame": "exames",
    "exames": "exames",
    "agendamento": "agendamentos",
    "agendamentos": "agendamentos",
    "atendimento": "atendimento",
  };

  return equivalencias[texto] || "atendimento";
}

function nomeDepartamento(valor) {
  const id = normalizarDepartamento(valor);

  return (
    DEPARTAMENTOS.find((item) => item.id === id)?.nome ||
    "Atendimento"
  );
}

// ==========================================
// IDENTIFICAÇÃO E NORMALIZAÇÃO DOS CANAIS
// ==========================================

function normalizarCanal(valor) {
  const texto = String(valor || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  if (
    texto === "ig" ||
    texto.includes("instagram")
  ) {
    return "instagram";
  }

  if (
    texto.includes("facebook") ||
    texto.includes("messenger") ||
    texto === "fb"
  ) {
    return "facebook";
  }

  if (
    texto === "wa" ||
    texto === "whats" ||
    texto.includes("whatsapp")
  ) {
    return "whatsapp";
  }

  return "";
}

function identificarCanalConversa(conversa) {
  const campos = [
    conversa?.canal,
    conversa?.tipoCanal,
    conversa?.plataforma,
    conversa?.origem,
    conversa?.provedor,
    conversa?.tipo,
    conversa?.provider,
    conversa?.platform,
  ];

  for (const campo of campos) {
    const canalIdentificado = normalizarCanal(campo);
    if (canalIdentificado) return canalIdentificado;
  }

  // Compatibilidade com conversas Meta que possuem os IDs da conta,
  // mesmo quando um registro antigo não tem o campo "canal".
  if (conversa?.instagramId || conversa?.instagramAccountId || conversa?.instagramUserId) {
    return "instagram";
  }

  if (conversa?.pageId || conversa?.facebookPageId || conversa?.messengerPageId) {
    return "facebook";
  }

  // Alguns registros guardam o canal apenas no ID do token Meta.
  const tokenId = String(conversa?.metaTokenId || "").toLowerCase();
  if (tokenId.startsWith("instagram_") || tokenId.startsWith("ig_")) {
    return "instagram";
  }
  if (tokenId.startsWith("facebook_") || tokenId.startsWith("messenger_")) {
    return "facebook";
  }

  // Compatibilidade com registros antigos do WhatsApp.
  if (
    conversa?.telefone ||
    conversa?.phone ||
    conversa?.waId ||
    conversa?.phoneNumberId ||
    conversa?.numeroConectadoId ||
    conversa?.remoteJid
  ) {
    return "whatsapp";
  }

  return "";
}

// ==========================================
// DATAS
// ==========================================

function converterData(valor) {
  if (!valor) return null;

  if (typeof valor?.toDate === "function") {
    return valor.toDate();
  }

  if (typeof valor === "number") {
    return new Date(valor);
  }

  if (typeof valor === "string") {
    return new Date(valor);
  }

  if (valor?.seconds) {
    return new Date(valor.seconds * 1000);
  }

  return null;
}

function dataHora(valor) {
  const data = converterData(valor);

  if (!data || Number.isNaN(data.getTime())) {
    return "";
  }

  return data.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ==========================================
// ÍCONES DOS CANAIS
// ==========================================

function iconeCanal(canal) {
  switch ((canal || "").toLowerCase()) {
    case "instagram":
      return <Camera size={18} color="#c026d3" />;

    case "facebook":
      return <Users size={18} color="#2563eb" />;

    default:
      return <MessageCircle size={18} color="#16a34a" />;
  }
}

// ==========================================
// TEXTO DAS MENSAGENS
// ==========================================

function textoMensagem(msg) {
  if (msg.texto) return msg.texto;
  if (msg.conteudo) return msg.conteudo;
  if (msg.body) return msg.body;
  if (msg.message) return typeof msg.message === "string" ? msg.message : (msg.message?.text || msg.message?.body || "Mensagem recebida");

  switch (msg.tipo) {
    case "image":
      return "Imagem recebida";

    case "document":
      return "Documento recebido";

    case "audio":
      return "Áudio recebido";

    case "video":
      return "Vídeo recebido";

    case "sticker":
      return "Figurinha recebida";

    case "location":
      return "Localização recebida";

    case "contacts":
      return "Contato recebido";

    default:
      return "Mensagem recebida";
  }
}

function iconeMensagem(tipo) {
  switch (tipo) {
    case "image":
      return <Image size={15} />;

    case "document":
      return <FileText size={15} />;

    case "audio":
      return <Mic size={15} />;

    case "location":
      return <MapPin size={15} />;

    default:
      return null;
  }
}

function quantidadeNaoLidas(conversa) {
  const valor =
    conversa?.naoLidas ??
    conversa?.mensagensNaoLidas ??
    conversa?.unreadCount ??
    conversa?.unread ??
    0;
  const numero = Number(valor);
  return Number.isFinite(numero) && numero > 0 ? Math.floor(numero) : 0;
}

function urlMidia(msg) {
  return (
    msg?.mediaUrl ||
    msg?.url ||
    msg?.arquivoUrl ||
    msg?.anexo?.url ||
    msg?.media?.url ||
    msg?.message?.image?.url ||
    msg?.message?.audio?.url ||
    ""
  );
}

function tipoMidia(msg) {
  const tipo = String(msg?.tipo || msg?.type || msg?.messageType || "").toLowerCase();
  const mime = String(msg?.mimeType || msg?.mimetype || msg?.anexo?.mimeType || "").toLowerCase();
  if (tipo.includes("image") || mime.startsWith("image/")) return "image";
  if (tipo.includes("audio") || tipo.includes("voice") || mime.startsWith("audio/")) return "audio";
  if (tipo.includes("video") || mime.startsWith("video/")) return "video";
  if (tipo.includes("document") || mime.includes("pdf")) return "document";
  return tipo;
}

// ==========================================
// COMPONENTE PRINCIPAL
// ==========================================

export default function WhatsApp({ usuario, onNavigate, canalInicial = "todos", tituloPersonalizado }) {
  const [canal, setCanal] = useState(canalInicial);
  const [departamento, setDepartamento] = useState("todos");

  const [busca, setBusca] = useState("");

  const [conversas, setConversas] = useState([]);
  const [conversaAtiva, setConversaAtiva] = useState(null);
  const [mensagens, setMensagens] = useState([]);
  const historicoRef = useRef(null);
  const [mostrarEmojis, setMostrarEmojis] = useState(false);

  const [carregando, setCarregando] = useState(true);
  const [carregandoMensagens, setCarregandoMensagens] = useState(false);

  const [erro, setErro] = useState("");
  const [sucesso, setSucesso] = useState("");

  // Resultado do OAuth: o callback retorna diretamente para /whatsapp.
  useEffect(() => {
    const parametros = new URLSearchParams(window.location.search);
    const resultado = parametros.get("meta");
    if (!resultado) return;

    const mensagens = {
      instagram_conectado: "Instagram Direct conectado. A Central de Conversas está pronta para receber mensagens após a confirmação do webhook.",
      instagram_parcial: "Instagram autorizado, mas a inscrição do webhook precisa ser conferida no painel da Meta.",
      instagram_erro: "Não foi possível concluir a conexão do Instagram. Confira as configurações da Meta e tente novamente.",
      facebook_conectado: "Messenger do Facebook conectado. A Central de Conversas está pronta para receber mensagens após a confirmação do webhook.",
      facebook_parcial: "Facebook autorizado parcialmente. Confira a inscrição do webhook das Páginas no painel da Meta.",
      facebook_erro: "Não foi possível concluir a conexão do Facebook. Confira as configurações da Meta e tente novamente.",
    };

    if (mensagens[resultado]) {
      if (resultado.endsWith("_erro")) {
        setErro(mensagens[resultado]);
        setSucesso("");
      } else {
        setSucesso(mensagens[resultado]);
        setErro("");
      }
    }

    parametros.delete("meta");
    const query = parametros.toString();
    const urlLimpa = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    window.history.replaceState({}, document.title, urlLimpa);
  }, []);

  const [mostrarRedirecionamento, setMostrarRedirecionamento] =
    useState(false);

  const [departamentoDestino, setDepartamentoDestino] =
    useState("vendas");

  const [redirecionando, setRedirecionando] = useState(false);

  const [textoResposta, setTextoResposta] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [sincronizandoMeta, setSincronizandoMeta] = useState(false);

  // ==========================================
  // RECEBER CONVERSAS DO FIRESTORE
  // ==========================================

  useEffect(() => {
    if (!usuario?.uid) {
      setConversas([]);
      setCarregando(false);
      setErro("Usuário não identificado ou sem sessão ativa.");
      return undefined;
    }

    setCarregando(true);

    // Não usar orderBy no servidor: documentos antigos sem atualizadoEm
    // também precisam aparecer. A ordenação é feita no cliente abaixo.
    const conversasRef = collection(db, "atendimento_conversas");

    const cancelar = onSnapshot(
      conversasRef,
      (snapshot) => {
        const lista = snapshot.docs.map((documento) => ({
          ...documento.data(),
          id: documento.id,
        }));

        lista.sort((a, b) => {
          const dataA = converterData(a.atualizadoEm || a.ultimaMensagemEm || a.criadoEm)?.getTime() || 0;
          const dataB = converterData(b.atualizadoEm || b.ultimaMensagemEm || b.criadoEm)?.getTime() || 0;
          return dataB - dataA;
        });

        setConversas(lista);

        setConversaAtiva((atual) => {
          if (!atual) return null;

          return lista.find((item) => item.id === atual.id) || null;
        });

        setCarregando(false);
        setErro("");
      },
      (error) => {
        console.error("Erro ao receber conversas:", error);

        setErro(
          error.code === "permission-denied"
            ? "Acesso negado pelo Firestore. Verifique as regras de atendimento."
            : "Não foi possível carregar as conversas."
        );

        setCarregando(false);
      }
    );

    return () => cancelar();
  }, [usuario?.uid]);

  // ==========================================
  // RECEBER MENSAGENS DA CONVERSA
  // ==========================================

  useEffect(() => {
    if (!conversaAtiva?.id) {
      setMensagens([]);
      setCarregandoMensagens(false);
      return undefined;
    }

    setMensagens([]);
    setCarregandoMensagens(true);

    // Buscar todas as mensagens, inclusive registros legados sem criadoEm.
    const mensagensRef = collection(
      db,
      "atendimento_conversas",
      conversaAtiva.id,
      "mensagens"
    );

    const cancelar = onSnapshot(
      mensagensRef,
      (snapshot) => {
        const lista = snapshot.docs.map((documento) => ({
          ...documento.data(),
          id: documento.id,
        }));

        lista.sort((a, b) => {
          const dataA = converterData(a.criadoEm || a.timestamp || a.data)?.getTime() || 0;
          const dataB = converterData(b.criadoEm || b.timestamp || b.data)?.getTime() || 0;
          return dataA - dataB;
        });

        setMensagens(lista);
        setCarregandoMensagens(false);
      },
      (error) => {
        console.error("Erro ao receber mensagens:", error);

        setCarregandoMensagens(false);
        setErro("Não foi possível carregar o histórico desta conversa.");
      }
    );

    return () => cancelar();
  }, [conversaAtiva?.id]);

  // Mantém o histórico no fim quando uma conversa abre ou recebe mensagem.
  useEffect(() => {
    const elemento = historicoRef.current;
    if (!elemento) return;
    elemento.scrollTop = elemento.scrollHeight;
  }, [mensagens, conversaAtiva?.id]);

  // ==========================================
  // IMPORTAR CONVERSAS DO INBOX META
  // Usa a rota existente POST /api/meta/sincronizar.
  // O backend consulta a API oficial e grava no Firestore;
  // o onSnapshot acima atualiza a lista automaticamente.
  // ==========================================

  async function sincronizarInboxMeta() {
    if (sincronizandoMeta) return;

    const usuarioAtual = getAuth().currentUser;
    if (!usuarioAtual) {
      setErro("Sua sessão expirou. Entre novamente para sincronizar o Inbox.");
      return;
    }

    const canaisParaSincronizar =
      canal === "facebook" || canal === "instagram"
        ? [canal]
        : ["facebook", "instagram"];

    setSincronizandoMeta(true);
    setErro("");
    setSucesso("");

    try {
      const token = await usuarioAtual.getIdToken();

      const resultados = await Promise.all(
        canaisParaSincronizar.map(async (canalMeta) => {
          const resposta = await fetch(`${API_URL}/api/meta/sincronizar`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ canal: canalMeta }),
          });

          const dados = await resposta.json().catch(() => ({}));

          if (!resposta.ok || dados.sucesso === false) {
            throw new Error(
              `${canalMeta === "instagram" ? "Instagram Direct" : "Facebook Messenger"}: ${
                dados.detalhe || dados.mensagem || `HTTP ${resposta.status}`
              }`
            );
          }

          return {
            canal: canalMeta,
            conversas: Number(dados.conversasImportadas || 0),
            mensagens: Number(dados.mensagensImportadas || 0),
            avisos: Array.isArray(dados.avisos) ? dados.avisos : [],
          };
        })
      );

      const resumo = resultados
        .map((item) =>
          `${item.canal === "instagram" ? "Instagram" : "Facebook"}: ${item.conversas} conversas e ${item.mensagens} mensagens`
        )
        .join(" · ");

      const avisos = resultados.flatMap((item) => item.avisos);
      setSucesso(
        `Sincronização concluída. ${resumo}. As conversas estão sendo atualizadas pelo Firestore.${
          avisos.length ? ` Avisos: ${avisos.slice(0, 3).join(" | ")}` : ""
        }`
      );
    } catch (error) {
      console.error("[Central de Conversas] Erro ao sincronizar Inbox Meta:", error);
      setErro(
        error.message ||
        "Não foi possível importar as conversas. Confira a conexão Meta, as permissões e os tokens no backend."
      );
    } finally {
      setSincronizandoMeta(false);
    }
  }

  // ==========================================
  // FILTRAR CONVERSAS
  // ==========================================

  const conversasFiltradas = useMemo(() => {
    const termo = busca.trim().toLocaleLowerCase("pt-BR");

    return conversas.filter((item) => {
      const departamentoConversa = normalizarDepartamento(
        item.departamento
      );

      const departamentoOk =
        departamento === "todos" ||
        departamentoConversa === departamento;

      const canalConversa = identificarCanalConversa(item);

      const canalOk =
        canal === "todos" || canalConversa === canal;

      const texto = [
        item.contatoNome,
        item.nome,
        item.telefone,
        item.phone,
        item.waId,
        item.username,
        item.instagramUsername,
        item.contatoId,
        item.metaContaId,
        item.ultimaMensagem,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase("pt-BR");

      return (
        departamentoOk &&
        canalOk &&
        (!termo || texto.includes(termo))
      );
    });
  }, [conversas, departamento, canal, busca]);

  // ==========================================
  // CONTADORES POR DEPARTAMENTO
  // ==========================================

  function contarConversas(id) {
    return conversas.filter((item) => {
      const departamentoConversa = normalizarDepartamento(
        item.departamento
      );

      const departamentoOk =
        id === "todos" || departamentoConversa === id;

      const canalConversa = identificarCanalConversa(item);

      const canalOk =
        canal === "todos" || canalConversa === canal;

      return departamentoOk && canalOk;
    }).length;
  }

  // ==========================================
  // ABRIR CONVERSA
  // ==========================================

  function abrirConversa(item) {
    setErro("");
    setSucesso("");
    setMostrarRedirecionamento(false);
    setTextoResposta("");
    setMostrarEmojis(false);
    setConversaAtiva(item);

    // Zera o contador de não lidas no documento da conversa.
    if (quantidadeNaoLidas(item) > 0) {
      updateDoc(doc(db, "atendimento_conversas", item.id), {
        naoLidas: 0,
        atualizadoEm: serverTimestamp(),
      }).catch((error) => {
        console.warn("Não foi possível marcar a conversa como lida:", error);
      });
    }
  }

  // ==========================================
  // TROCAR DEPARTAMENTO
  // ==========================================

  async function redirecionarConversa() {
    if (!conversaAtiva?.id) {
      setErro("Selecione uma conversa primeiro.");
      return;
    }

    if (!DEPARTAMENTOS.some(
      (item) => item.id === departamentoDestino && item.id !== "todos"
    )) {
      setErro("Selecione um departamento válido.");
      return;
    }

    setRedirecionando(true);
    setErro("");
    setSucesso("");

    try {
      const usuarioAtual = getAuth().currentUser;

      if (!usuarioAtual) {
        throw new Error("Sua sessão expirou. Entre novamente.");
      }

      const destino = normalizarDepartamento(departamentoDestino);

      await updateDoc(
        doc(db, "atendimento_conversas", conversaAtiva.id),
        {
          departamento: destino,
          atualizadoEm: serverTimestamp(),
        }
      );

      setConversaAtiva((atual) =>
        atual ? { ...atual, departamento: destino } : atual
      );
      setDepartamento(destino);
      setMostrarRedirecionamento(false);

      setSucesso(
        `Conversa encaminhada para ${nomeDepartamento(destino)}.`
      );
    } catch (error) {
      console.error("Erro ao redirecionar conversa:", error);

      if (error.code === "permission-denied") {
        setErro(
          "O Firestore recusou o redirecionamento. Confira se as regras permitem alterar somente departamento e atualizadoEm. Se estiver enviando departamentoAtualizadoPor, retire esse campo ou autorize-o nas regras."
        );
      } else {
        setErro(error.message || "Não foi possível redirecionar a conversa.");
      }
    } finally {
      setRedirecionando(false);
    }
  }

  // ==========================================
  // ENVIAR RESPOSTA AO CLIENTE
  // ==========================================

  
async function enviarResposta(event) {
  event?.preventDefault();

  const texto = textoResposta.trim();

  if (!texto || enviando) return;

  if (!conversaAtiva?.id) {
    setErro("Selecione uma conversa para responder.");
    return;
  }

  const canalAtual = identificarCanalConversa(conversaAtiva);

  if (!canalAtual) {
    setErro(
      "Não foi possível identificar o canal desta conversa. Confira o campo canal no Firestore."
    );
    return;
  }

  const ehMeta = ["instagram", "facebook"].includes(canalAtual);

  if (ehMeta && !conversaAtiva.contatoId) {
    setErro(
      "Esta conversa não possui o identificador do contato necessário para responder pelo Instagram ou Facebook."
    );
    return;
  }

  if (
    canalAtual === "whatsapp" &&
    !(conversaAtiva.telefone || conversaAtiva.phone || conversaAtiva.waId)
  ) {
    setErro(
      "Esta conversa não possui telefone cadastrado."
    );
    return;
  }

  if (
    !["whatsapp", "instagram", "facebook"].includes(
      canalAtual
    )
  ) {
    setErro("Canal de atendimento não reconhecido.");
    return;
  }

  setEnviando(true);
  setErro("");
  setSucesso("");

  try {
    const usuarioAtual = getAuth().currentUser;

    if (!usuarioAtual) {
      throw new Error(
        "Sua sessão expirou. Entre novamente."
      );
    }

    const token = await usuarioAtual.getIdToken();

    const endpoint = ehMeta
      ? "/api/meta/enviar"
      : "/api/whatsapp/enviar";

    const corpo = ehMeta
      ? {
          conversationId: conversaAtiva.id,
          texto,
        }
      : {
          conversationId: conversaAtiva.id,
          texto,
          canal: "whatsapp",
          telefone:
            conversaAtiva.telefone ||
            conversaAtiva.phone ||
            conversaAtiva.waId ||
            conversaAtiva.remoteJid ||
            null,
          numeroConectadoId:
            conversaAtiva.numeroConectadoId ||
            conversaAtiva.phoneNumberId ||
            null,
          departamento: normalizarDepartamento(
            conversaAtiva.departamento
          ),
        };

    const resposta = await fetch(
      `${API_URL}${endpoint}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(corpo),
      }
    );

    const dados = await resposta.json().catch(() => ({}));

    if (!resposta.ok || dados.sucesso === false) {
      throw new Error(
        dados.erro ||
        dados.message ||
        dados.mensagem ||
        `Falha no envio. HTTP ${resposta.status}.`
      );
    }

    setTextoResposta("");

    setSucesso(
      dados.mensagem ||
      "Mensagem enviada com sucesso."
    );

  } catch (error) {
    console.error(
      "Erro ao enviar mensagem:",
      error
    );

    setErro(
      error.message ||
      "Não foi possível enviar a mensagem."
    );

  } finally {
    setEnviando(false);
  }
}


  // ==========================================
  // INTERFACE
  // ==========================================

  return (
    <section style={pagina}>
      <style>{`
        .ds-chat-scroll { scrollbar-width: thin; scrollbar-color: #94a3b8 #e2e8f0; }
        .ds-chat-scroll::-webkit-scrollbar { width: 10px; height: 10px; }
        .ds-chat-scroll::-webkit-scrollbar-track { background: #e2e8f0; border-radius: 8px; }
        .ds-chat-scroll::-webkit-scrollbar-thumb { background: #94a3b8; border: 2px solid #e2e8f0; border-radius: 8px; }
        .ds-chat-scroll::-webkit-scrollbar-thumb:hover { background: #64748b; }
        @media (max-width: 900px) {
          .ds-central-layout { grid-template-columns: minmax(0, 1fr) !important; height: auto !important; max-height: none !important; }
          .ds-central-layout > aside { max-height: 300px; min-height: 180px; border-right: 0 !important; border-bottom: 1px solid #e2e8f0; }
          .ds-central-layout > main { min-height: 520px; }
        }
        @media (max-width: 560px) {
          .ds-central-layout > main { min-height: 560px; }
          .ds-central-layout textarea { font-size: 16px !important; }
          .ds-central-layout form button[type="submit"] { min-width: 48px; padding: 10px; }
        }
      `}</style>
      {/* CABEÇALHO */}

      <header style={topo}>
        <div>
          <h1 style={titulo}>Central de conversas</h1>

          <p style={subtitulo}>
            Atendimento integrado aos canais digitais.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={sincronizarInboxMeta}
            disabled={sincronizandoMeta}
            style={{
              ...botaoPrimario,
              background: sincronizandoMeta ? "#64748b" : "#0f766e",
              opacity: sincronizandoMeta ? 0.75 : 1,
              cursor: sincronizandoMeta ? "wait" : "pointer",
            }}
            title="Importar conversas existentes do Instagram Direct e Facebook Messenger"
          >
            <RefreshCw size={16} />
            {sincronizandoMeta ? "Importando Inbox..." : "Importar Inbox Meta"}
          </button>

          <button
            type="button"
            onClick={() => onNavigate?.("/whatsapp/numeros")}
            style={botaoPrimario}
          >
            <Phone size={17} />
            Conectar telefones e contas
          </button>
        </div>
      </header>

      {/* ALERTAS */}

      {erro && (
        <div style={erroStyle}>
          <AlertCircle size={18} />
          <span>{erro}</span>

          <button
            type="button"
            onClick={() => setErro("")}
            style={fecharAlerta}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {sucesso && (
        <div style={sucessoStyle}>
          <MessageCircle size={18} />
          <span>{sucesso}</span>

          <button
            type="button"
            onClick={() => setSucesso("")}
            style={fecharAlerta}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* ABAS DE DEPARTAMENTOS */}

      <div style={departamentosContainer}>
        <div style={departamentosTitulo}>
          <div>
            <strong>Caixas de entrada</strong>
            <p>Selecione o departamento para visualizar suas conversas.</p>
          </div>

          <RefreshCw size={18} color="#64748b" />
        </div>

        <div style={abasDepartamentos}>
          {DEPARTAMENTOS.map((item) => {
            const Icone = item.icone;
            const ativo = departamento === item.id;
            const total = contarConversas(item.id);

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setDepartamento(item.id);
                  setConversaAtiva(null);
                  setMensagens([]);
                  setErro("");
                  setSucesso("");
                  setMostrarRedirecionamento(false);
                }}
                style={{
                  ...abaDepartamento,
                  ...(ativo ? abaDepartamentoAtiva : {}),
                }}
              >
                <Icone size={18} />

                <span>{item.nome}</span>

                <span
                  style={{
                    ...contador,
                    ...(ativo ? contadorAtivo : {}),
                  }}
                >
                  {total}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* LAYOUT PRINCIPAL */}

      <div className="ds-central-layout" style={layout}>
        {/* LISTA DE CONVERSAS */}

        <aside style={listaPainel}>
          <div style={listaCabecalho}>
            <div style={listaTituloLinha}>
              <strong>
                {departamento === "todos"
                  ? "Todas as conversas"
                  : `Caixa de ${nomeDepartamento(departamento)}`}
              </strong>

              <span style={quantidade}>
                {conversasFiltradas.length}
              </span>
            </div>

            {/* BUSCA */}

            <div style={buscaContainer}>
              <Search size={17} color="#94a3b8" />

              <input
                value={busca}
                onChange={(event) => setBusca(event.target.value)}
                placeholder="Buscar nome ou telefone..."
                style={campoBusca}
              />
            </div>

            {/* FILTROS DE CANAL */}

            {canalInicial === "todos" ? (
            <div style={abasCanais}>
              {CANAIS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setCanal(item.id)}
                  style={{
                    ...abaCanal,
                    ...(canal === item.id ? abaCanalAtiva : {}),
                  }}
                >
                  {item.nome}
                </button>
              ))}
            </div>
            ) : (
              <div style={{ ...abasCanais, color: "#64748b", fontSize: 13, fontWeight: 600 }}>
                Exibindo somente {canalInicial === "instagram" ? "Instagram Direct" : "Facebook Messenger"}
              </div>
            )}
          </div>

          {/* CONVERSAS */}

          <div className="ds-chat-scroll" style={listaConversas}>
            {carregando ? (
              <div style={estadoVazio}>
                <RefreshCw size={22} />
                Carregando conversas...
              </div>
            ) : conversasFiltradas.length === 0 ? (
              <div style={estadoVazio}>
                <Inbox size={34} color="#94a3b8" />

                <strong>Nenhuma conversa nesta caixa</strong>

                <span>
                  As mensagens recebidas ou encaminhadas para este
                  departamento aparecerão aqui.
                </span>
              </div>
            ) : (
              conversasFiltradas.map((item) => {
                const ativa = conversaAtiva?.id === item.id;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => abrirConversa(item)}
                    style={{
                      ...itemConversa,
                      ...(ativa ? itemConversaAtiva : {}),
                    }}
                  >
                    <div style={itemConversaTopo}>
                      <strong>
                        {item.contatoNome || item.nome || item.instagramUsername || item.username || item.telefone || item.phone || item.waId || item.contatoId || "Contato"}
                      </strong>

                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
                        {iconeCanal(identificarCanalConversa(item))}
                        {quantidadeNaoLidas(item) > 0 && (
                          <span style={badgeNaoLidas}>
                            {quantidadeNaoLidas(item) > 99 ? "99+" : quantidadeNaoLidas(item)}
                          </span>
                        )}
                      </span>
                    </div>

                    <p style={ultimaMensagem}>
                      {item.ultimaMensagem || "Mensagem recebida"}
                    </p>

                    <div style={itemConversaRodape}>
                      <span>{dataHora(item.atualizadoEm)}</span>

                      <span style={tagDepartamento}>
                        {nomeDepartamento(item.departamento)}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* PAINEL DA CONVERSA */}

        <main style={chatPainel}>
          {!conversaAtiva ? (
            <div style={painelInicial}>
              <MessageCircle size={43} color="#16a34a" />

              <h2>Central de atendimento</h2>

              <p>
                Selecione uma conversa na caixa de entrada para
                visualizar o histórico e responder ao cliente.
              </p>
            </div>
          ) : (
            <>
              {/* CABEÇALHO DA CONVERSA */}

              <div style={chatCabecalho}>
                <button
                  type="button"
                  onClick={() => {
                    setConversaAtiva(null);
                    setMensagens([]);
                  }}
                  style={botaoVoltar}
                >
                  <ArrowLeft size={19} />
                </button>

                <div style={{ minWidth: 0 }}>
                  <strong style={nomeContato}>
                    {conversaAtiva.contatoNome ||
                      conversaAtiva.instagramUsername ||
                      conversaAtiva.username ||
                      conversaAtiva.telefone ||
                      conversaAtiva.phone ||
                      conversaAtiva.waId ||
                      conversaAtiva.contatoId ||
                      "Contato"}
                  </strong>

                  <div style={informacaoContato}>
                    {conversaAtiva.telefone || conversaAtiva.phone || conversaAtiva.waId || conversaAtiva.contatoId || "Sem identificador"} ·{" "}
                    {{
                      instagram: "Direct do Instagram",
                      facebook: "Messenger do Facebook",
                      whatsapp: "WhatsApp",
                    }[identificarCanalConversa(conversaAtiva)] || "Canal"}
                    {" · "}
                    {nomeDepartamento(conversaAtiva.departamento)}
                  </div>
                </div>

                <div style={{ marginLeft: "auto" }}>
                  {iconeCanal(identificarCanalConversa(conversaAtiva))}
                </div>
              </div>

              {/* REDIRECIONAMENTO */}

              <div style={redirecionarArea}>
                <button
                  type="button"
                  onClick={() =>
                    setMostrarRedirecionamento((atual) => !atual)
                  }
                  style={botaoRedirecionar}
                >
                  <ArrowRightLeft size={16} />
                  Redirecionar
                </button>

                {mostrarRedirecionamento && (
                  <div style={redirecionarPainel}>
                    <strong>Redirecionar conversa</strong>

                    <p style={subtitulo}>
                      Escolha a caixa de entrada que receberá esta conversa.
                    </p>

                    <select
                      value={departamentoDestino}
                      onChange={(event) =>
                        setDepartamentoDestino(event.target.value)
                      }
                      style={campoSelect}
                    >
                      {DEPARTAMENTOS.filter(
                        (item) => item.id !== "todos"
                      ).map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.nome}
                        </option>
                      ))}
                    </select>

                    <div style={botoesRedirecionamento}>
                      <button
                        type="button"
                        onClick={() => setMostrarRedirecionamento(false)}
                        style={botaoCancelar}
                      >
                        Cancelar
                      </button>

                      <button
                        type="button"
                        onClick={redirecionarConversa}
                        disabled={redirecionando}
                        style={botaoPrimario}
                      >
                        {redirecionando
                          ? "Redirecionando..."
                          : "Confirmar redirecionamento"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* HISTÓRICO */}

              <div ref={historicoRef} className="ds-chat-scroll" style={historico}>
                {carregandoMensagens ? (
                  <div style={estadoVazio}>
                    <RefreshCw size={22} />
                    Carregando mensagens...
                  </div>
                ) : mensagens.length === 0 ? (
                  <div style={estadoVazio}>
                    <MessageCircle size={30} />

                    <strong>Nenhuma mensagem encontrada</strong>

                    <span>
                      O histórico desta conversa aparecerá aqui.
                    </span>
                  </div>
                ) : (
                  mensagens.map((msg) => {
                    const enviada = msg.direcao === "enviada";

                    return (
                      <div
                        key={msg.id}
                        style={{
                          display: "flex",
                          justifyContent: enviada
                            ? "flex-end"
                            : "flex-start",
                          marginBottom: 12,
                        }}
                      >
                        <div
                          style={{
                            ...balaoMensagem,
                            background: enviada ? "#dcfce7" : "#fff",
                          }}
                        >
                          {msg.tipo && msg.tipo !== "text" && (
                            <div style={tipoMensagem}>
                              {iconeMensagem(msg.tipo)}
                              {msg.tipo}
                            </div>
                          )}

                          {(() => {
                            const tipo = tipoMidia(msg);
                            const url = urlMidia(msg);
                            if (url && tipo === "image") {
                              return (
                                <a href={url} target="_blank" rel="noreferrer" style={{ display: "block" }}>
                                  <img src={url} alt="Imagem enviada na conversa" style={midiaImagem} loading="lazy" />
                                </a>
                              );
                            }
                            if (url && tipo === "audio") {
                              return <audio controls preload="metadata" src={url} style={{ width: "min(280px, 100%)" }}>Seu navegador não reproduz este áudio.</audio>;
                            }
                            if (url && tipo === "video") {
                              return <video controls preload="metadata" src={url} style={midiaVideo}>Seu navegador não reproduz este vídeo.</video>;
                            }
                            if (url && tipo === "document") {
                              return <a href={url} target="_blank" rel="noreferrer" style={linkArquivo}><FileText size={16} /> {msg.nomeArquivo || msg.fileName || "Abrir documento"} <ExternalLink size={13} /></a>;
                            }
                            return <div style={textoBalao}>{textoMensagem(msg)}</div>;
                          })()}

                          <div style={{ ...horaMensagem, display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 5 }}>
                            <span>{dataHora(msg.criadoEm)}</span>
                            {enviada && (
                              <span
                                title={{
                                  read: "Lida",
                                  delivered: "Entregue",
                                  sent: "Enviada",
                                  enviada: "Enviada",
                                  failed: "Falha no envio",
                                }[String(msg.status || "").toLowerCase()] || "Enviada"}
                                style={{ display: "inline-flex", color: String(msg.status || "").toLowerCase() === "read" ? "#2563eb" : "#64748b" }}
                              >
                                {["read", "lida"].includes(String(msg.status || "").toLowerCase())
                                  ? <CheckCheck size={15} />
                                  : ["delivered", "entregue"].includes(String(msg.status || "").toLowerCase())
                                    ? <CheckCheck size={15} />
                                    : <Check size={15} />}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {/* CAMPO DE RESPOSTA */}

              <form onSubmit={enviarResposta} style={respostaArea} aria-label="Enviar mensagem ao contato">
                <div style={respostaFerramentas}>
                  <button
                    type="button"
                    title="Inserir emoji"
                    style={botaoFerramenta}
                    onClick={() => setMostrarEmojis((valor) => !valor)}
                  >
                    <Smile size={18} />
                  </button>
                  <button
                    type="button"
                    title="Anexar arquivo"
                    style={botaoFerramenta}
                    onClick={() =>
                      setErro("O envio de anexos ainda precisa ser implementado no backend.")
                    }
                  >
                    <Paperclip size={18} />
                  </button>

                  <button
                    type="button"
                    title="Enviar imagem"
                    style={botaoFerramenta}
                    onClick={() =>
                      setErro("O envio de imagens ainda precisa ser implementado no backend.")
                    }
                  >
                    <Image size={18} />
                  </button>
                </div>

                {mostrarEmojis && (
                  <div style={painelEmojis} aria-label="Selecionar emoji">
                    {["😀","😁","😂","😊","😍","🥰","😘","😉","🤔","😢","🙏","👏","👍","❤️","🎉","💚","📅","🩺"].map((emoji) => (
                      <button key={emoji} type="button" style={botaoEmoji} onClick={() => setTextoResposta((texto) => `${texto}${emoji}`)}>{emoji}</button>
                    ))}
                  </div>
                )}

                <div style={respostaLinha}>
                  <textarea
                    value={textoResposta}
                    onChange={(event) =>
                      setTextoResposta(event.target.value)
                    }
                    placeholder="Digite sua mensagem..."
                    aria-label="Digite sua mensagem para o contato"
                    rows={2}
                    style={campoResposta}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey
                      ) {
                        event.preventDefault();
                        enviarResposta(event);
                      }
                    }}
                  />

                  <button
                    type="submit"
                    disabled={enviando || !textoResposta.trim()}
                    style={{
                      ...botaoEnviar,
                      opacity:
                        enviando || !textoResposta.trim() ? 0.6 : 1,
                    }}
                  >
                    <Send size={17} />
                    {enviando ? "Enviando..." : "Enviar"}
                  </button>
                </div>

                <small style={dicaEnvio}>
                  Enter para enviar · Shift + Enter para pular linha
                </small>
              </form>
            </>
          )}
        </main>
      </div>

      <p style={rodape}>
        Central atualizada em tempo real pelo Firestore; use “Importar Inbox Meta” para buscar conversas existentes nas contas autorizadas.
      </p>
    </section>
  );
}

// ==========================================
// ESTILOS
// ==========================================

const pagina = {
  padding: 16,
  minHeight: "calc(100vh - 90px)",
  boxSizing: "border-box",
  background: "#f8fafc",
  display: "flex",
  flexDirection: "column",
  width: "100%",
  minWidth: 0,
};

const topo = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 14,
  flexWrap: "wrap",
  marginBottom: 20,
};

const titulo = {
  margin: 0,
  fontSize: 25,
  color: "#0f172a",
};

const subtitulo = {
  color: "#64748b",
  fontSize: 12,
  margin: "5px 0 0",
};

const departamentosContainer = {
  background: "#fff",
  border: "1px solid #e2e8f0",
  borderRadius: 13,
  padding: 15,
  marginBottom: 15,
};

const departamentosTitulo = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  marginBottom: 13,
};

const abasDepartamentos = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))",
  gap: 9,
};

const abaDepartamento = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  border: "1px solid #e2e8f0",
  borderRadius: 9,
  background: "#fff",
  color: "#475569",
  padding: "12px 9px",
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 600,
};

const abaDepartamentoAtiva = {
  background: "#eff6ff",
  color: "#1d4ed8",
  border: "1px solid #93c5fd",
};

const contador = {
  background: "#f1f5f9",
  color: "#475569",
  borderRadius: 20,
  padding: "2px 7px",
  fontSize: 11,
};

const contadorAtivo = {
  background: "#dbeafe",
  color: "#1d4ed8",
};

const layout = {
  display: "grid",
  gridTemplateColumns: "minmax(260px, 350px) minmax(0, 1fr)",
  height: "clamp(430px, calc(100vh - 390px), 760px)",
  minHeight: 430,
  maxHeight: 760,
  flex: "0 0 auto",
  background: "#fff",
  border: "1px solid #e2e8f0",
  borderRadius: 13,
  overflow: "hidden",
};

const listaPainel = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  minHeight: 0,
  height: "100%",
  overflow: "hidden",
  borderRight: "1px solid #e2e8f0",
};

const listaCabecalho = {
  padding: 14,
  borderBottom: "1px solid #e2e8f0",
};

const listaTituloLinha = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  marginBottom: 12,
  color: "#0f172a",
};

const quantidade = {
  background: "#eff6ff",
  color: "#1d4ed8",
  padding: "3px 9px",
  borderRadius: 20,
  fontSize: 12,
};

const buscaContainer = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  border: "1px solid #cbd5e1",
  borderRadius: 8,
  padding: "0 10px",
};

const campoBusca = {
  width: "100%",
  border: 0,
  outline: "none",
  padding: "10px 0",
  fontSize: 13,
  minWidth: 0,
};

const abasCanais = {
  display: "flex",
  flexWrap: "wrap",
  gap: 5,
  marginTop: 11,
};

const abaCanal = {
  border: "1px solid #e2e8f0",
  borderRadius: 20,
  background: "#fff",
  color: "#475569",
  padding: "6px 9px",
  fontSize: 11,
  cursor: "pointer",
};

const abaCanalAtiva = {
  background: "#eff6ff",
  color: "#1d4ed8",
  border: "1px solid #bfdbfe",
};

const listaConversas = {
  flex: "1 1 0",
  minHeight: 0,
  height: 0,
  overflowY: "scroll",
  overflowX: "hidden",
  overscrollBehavior: "contain",
  scrollbarGutter: "stable both-edges",
  WebkitOverflowScrolling: "touch",
};

const itemConversa = {
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: 13,
  border: 0,
  borderBottom: "1px solid #f1f5f9",
  background: "#fff",
  cursor: "pointer",
};

const itemConversaAtiva = {
  background: "#eff6ff",
};

const itemConversaTopo = {
  display: "flex",
  alignItems: "center",
  justifyContent: "space-between",
  gap: 8,
  color: "#0f172a",
  fontSize: 14,
};

const ultimaMensagem = {
  color: "#64748b",
  fontSize: 12,
  margin: "7px 0",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const itemConversaRodape = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 6,
  color: "#94a3b8",
  fontSize: 10,
};

const tagDepartamento = {
  background: "#eff6ff",
  color: "#1d4ed8",
  borderRadius: 10,
  padding: "3px 7px",
};

const chatPainel = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
  minHeight: 0,
  height: "100%",
  overflow: "hidden",
  position: "relative",
};

const painelInicial = {
  margin: "auto",
  maxWidth: 390,
  padding: 25,
  textAlign: "center",
  color: "#64748b",
};

const chatCabecalho = {
  display: "flex",
  alignItems: "center",
  gap: 11,
  padding: 14,
  borderBottom: "1px solid #e2e8f0",
};

const botaoVoltar = {
  border: 0,
  background: "#f1f5f9",
  borderRadius: 8,
  padding: 8,
  cursor: "pointer",
};

const nomeContato = {
  display: "block",
  color: "#0f172a",
  fontSize: 15,
};

const informacaoContato = {
  color: "#64748b",
  fontSize: 11,
  marginTop: 4,
  overflowWrap: "anywhere",
};

const redirecionarArea = {
  padding: "10px 13px",
  borderBottom: "1px solid #e2e8f0",
};

const botaoRedirecionar = {
  display: "inline-flex",
  alignItems: "center",
  gap: 7,
  border: "1px solid #cbd5e1",
  background: "#fff",
  color: "#334155",
  padding: "8px 11px",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 12,
};

const redirecionarPainel = {
  marginTop: 12,
  padding: 13,
  background: "#f8fafc",
  border: "1px solid #e2e8f0",
  borderRadius: 9,
};

const campoSelect = {
  display: "block",
  width: "100%",
  boxSizing: "border-box",
  marginTop: 10,
  padding: 10,
  border: "1px solid #cbd5e1",
  borderRadius: 8,
  background: "#fff",
};

const botoesRedirecionamento = {
  display: "flex",
  justifyContent: "flex-end",
  flexWrap: "wrap",
  gap: 8,
  marginTop: 11,
};

const botaoCancelar = {
  border: "1px solid #cbd5e1",
  background: "#fff",
  color: "#475569",
  borderRadius: 8,
  padding: "9px 12px",
  cursor: "pointer",
};

const historico = {
  flex: "1 1 0",
  minHeight: 0,
  height: 0,
  overflowY: "scroll",
  overflowX: "hidden",
  overscrollBehavior: "contain",
  scrollbarGutter: "stable both-edges",
  WebkitOverflowScrolling: "touch",
  padding: 16,
  background: "#f8fafc",
};

const balaoMensagem = {
  maxWidth: "min(78%, 520px)",
  padding: "11px 14px",
  borderRadius: 13,
  border: "1px solid #e2e8f0",
  boxShadow: "0 1px 2px #00000008",
};

const tipoMensagem = {
  display: "flex",
  alignItems: "center",
  gap: 6,
  color: "#64748b",
  fontSize: 11,
  marginBottom: 5,
};

const textoBalao = {
  fontSize: 14,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  color: "#1e293b",
};

const horaMensagem = {
  color: "#94a3b8",
  fontSize: 10,
  marginTop: 7,
  textAlign: "right",
};

const respostaArea = {
  flex: "0 0 auto",
  position: "relative",
  zIndex: 2,
  display: "flex",
  flexDirection: "column",
  gap: 8,
  width: "100%",
  boxSizing: "border-box",
  padding: 12,
  borderTop: "1px solid #e2e8f0",
  background: "#fff",
};

const respostaFerramentas = {
  display: "flex",
  gap: 9,
  marginBottom: 9,
};

const botaoFerramenta = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  border: 0,
  background: "transparent",
  color: "#64748b",
  cursor: "pointer",
  padding: 3,
};

const respostaLinha = {
  display: "flex",
  alignItems: "stretch",
  width: "100%",
  minWidth: 0,
  gap: 9,
};

const campoResposta = {
  flex: "1 1 auto",
  display: "block",
  width: "100%",
  minWidth: 0,
  minHeight: 48,
  maxHeight: 140,
  boxSizing: "border-box",
  resize: "vertical",
  border: "1px solid #cbd5e1",
  borderRadius: 9,
  padding: 11,
  fontSize: 14,
  lineHeight: 1.45,
  outline: "none",
  fontFamily: "inherit",
  background: "#fff",
  color: "#0f172a",
};

const botaoEnviar = {
  display: "inline-flex",
  flex: "0 0 auto",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
  minWidth: 104,
  border: 0,
  borderRadius: 9,
  padding: "10px 14px",
  background: "#16a34a",
  color: "#fff",
  fontWeight: 650,
  cursor: "pointer",
  alignSelf: "stretch",
};

const dicaEnvio = {
  display: "block",
  color: "#94a3b8",
  fontSize: 10,
  marginTop: 6,
};

const botaoPrimario = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  border: 0,
  borderRadius: 9,
  padding: "10px 14px",
  background: "#2563eb",
  color: "#fff",
  cursor: "pointer",
  fontWeight: 600,
  fontSize: 13,
};

const erroStyle = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  color: "#b91c1c",
  background: "#fef2f2",
  border: "1px solid #fecaca",
  padding: 12,
  borderRadius: 9,
  marginBottom: 13,
  fontSize: 13,
};

const sucessoStyle = {
  display: "flex",
  alignItems: "center",
  gap: 9,
  color: "#166534",
  background: "#f0fdf4",
  border: "1px solid #bbf7d0",
  padding: 12,
  borderRadius: 9,
  marginBottom: 13,
  fontSize: 13,
};

const fecharAlerta = {
  marginLeft: "auto",
  border: 0,
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};

const estadoVazio = {
  padding: 25,
  color: "#64748b",
  textAlign: "center",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 9,
  fontSize: 13,
};

const badgeNaoLidas = {
  minWidth: 19,
  height: 19,
  padding: "0 5px",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 20,
  background: "#16a34a",
  color: "#fff",
  fontSize: 10,
  fontWeight: 700,
};

const painelEmojis = {
  display: "flex",
  flexWrap: "wrap",
  gap: 4,
  padding: 8,
  marginBottom: 8,
  border: "1px solid #e2e8f0",
  borderRadius: 9,
  background: "#fff",
};

const botaoEmoji = {
  border: 0,
  borderRadius: 6,
  background: "transparent",
  padding: 5,
  fontSize: 20,
  cursor: "pointer",
};

const midiaImagem = {
  display: "block",
  maxWidth: "min(320px, 100%)",
  maxHeight: 340,
  objectFit: "contain",
  borderRadius: 9,
};

const midiaVideo = {
  display: "block",
  width: "min(320px, 100%)",
  maxHeight: 340,
  borderRadius: 9,
};

const linkArquivo = {
  display: "inline-flex",
  alignItems: "center",
  gap: 7,
  color: "#1d4ed8",
  fontSize: 13,
  textDecoration: "none",
};

const rodape = {
  color: "#94a3b8",
  fontSize: 11,
  marginTop: 11,
};
