/**
 * What changed in each release, written for the people who use the app (not
 * for developers): simple Portuguese, focused on what they can do now, with no
 * technical terms. Shown in Configurações → Novidades.
 *
 * Every release adds its entry at the top, with the same version as the
 * package.json (a test checks it) and the release date (YYYY-MM-DD).
 */
export interface ChangelogEntry {
  version: string;
  date: string;
  /** Things the user can do now. */
  added?: string[];
  /** Things that got better. */
  improved?: string[];
  /** Problems that were solved. */
  fixed?: string[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.1.0-beta.4",
    date: "2026-12-01",
    added: [
      "Agora você pode chamar pessoas para a sala de voz em que está. Os donos de servidor podem escolher quais cargos têm essa permissão.",
      "Ao assistir a uma tela compartilhada, você pode deixá-la em destaque com as outras em miniatura, ou parar de receber uma transmissão.",
      "Agora você pode sair de um servidor.",
      "Agora você pode convidar amigos para um servidor, e os convites aparecem como cartões no chat.",
      "Quem gerencia o servidor agora vê todos os convites, com quem os criou, até quando valem e quantas vezes podem ser usados.",
      "Agora você pode abrir o perfil das pessoas e ver em qual sala de voz elas estão.",
      "A busca rápida agora encontra conversas, servidores e canais (digite servidor#canal) e aceita comandos começando com /.",
      "Agora você pode soltar o chat da sala de voz em uma janela à parte e abrir as conversas em janelas próprias.",
    ],
    improved: [
      "O app lembra se você estava mudo ou com o som desligado, mesmo depois de sair da chamada ou reiniciar.",
      "As salas de voz podem ser expandidas e recolhidas, e o chat da chamada fica salvo.",
      "Na lista de membros, quem está fazendo alguma atividade aparece primeiro.",
      "Os painéis ficaram flutuantes e a caixa de mensagem recebe o foco sozinha, além de outros ajustes no visual.",
    ],
    fixed: [
      "Vídeos e emojis coloridos voltaram a funcionar na versão AppImage para Linux.",
    ],
  },
  {
    version: "0.1.0-beta.3",
    date: "2026-11-30",
    added: [
      "O Disc Voice agora se chama noxxie, com nome, ícone e cores novos. Suas conversas, servidores e configurações continuam do mesmo jeito.",
    ],
    improved: [
      "O visual do app foi renovado nos temas claro e escuro.",
      "O tema do app agora acompanha o do seu sistema, a menos que você escolha outro em Configurações › Temas.",
    ],
  },
  {
    version: "0.1.0-beta.2",
    date: "2026-11-30",
    added: [
      "Agora você pode escolher pronomes entre opções prontas nas configurações do perfil.",
    ],
    improved: [
      "As chamadas e as configurações ficaram mais claras e agradáveis de usar.",
    ],
    fixed: [
      "Agora você ouve o som de entrada quando entra em uma chamada.",
    ],
  },
  {
    version: "0.1.0-beta.1",
    date: "2026-11-30",
    added: [
      "Agora você pode fixar mensagens importantes clicando com o botão direito nelas, e ver todas na aba “Fixadas”, no topo do canal.",
      "Quem pode gerenciar canais agora consegue renomear ou excluir um canal clicando com o botão direito nele.",
      "Ao abrir uma conversa com mensagens não lidas, você volta para onde parou, com uma linha marcando onde começam as novas mensagens.",
      "Agora as mensagens podem ter títulos, listas, citações, texto menor e linhas separadoras.",
    ],
    improved: [
      "O app agora recebe as versões Beta automaticamente, com as novidades chegando antes.",
    ],
    fixed: [
      "Agora só o dono do servidor e quem recebe a permissão “Gerenciar canais” podem criar, renomear e excluir canais. Para que todos voltem a criar canais, dê essa permissão ao cargo @everyone nas configurações do servidor.",
    ],
  },
  {
    version: "0.1.0-alpha.4",
    date: "2026-11-30",
    added: [
      "Agora você pode responder a uma mensagem específica: a resposta mostra a mensagem original, e um clique leva até ela.",
      "Clique com o botão direito numa mensagem, numa pessoa ou numa imagem para ver as opções, como responder, reagir, abrir o perfil, enviar mensagem direta ou baixar o arquivo.",
      "Agora você pode baixar imagens, GIFs e vídeos das conversas para a pasta Downloads.",
      "Os servidores agora têm cargos com cores e permissões, e quem tem permissão pode banir pessoas e apagar mensagens de outros membros.",
      "O dono do servidor pode mudar o nome, a descrição e o ícone do servidor, ou excluí-lo, nas configurações do servidor.",
      "Organize os seus servidores na nova tela Gerenciar servidores.",
      "Continue na chamada enquanto navega pelo app: um aviso verde mostra onde você está e leva de volta para a sala com um clique.",
      "Nas conversas diretas, uma janelinha mostra quem está falando na chamada.",
      "Troque o microfone e a saída de som, ou desligue o áudio, direto pela barra da chamada.",
      "O app agora se atualiza sozinho quando sai uma versão nova.",
      "Veja o que mudou em cada versão em Configurações → Novidades.",
      "No Linux, agora também dá para instalar o Disc Voice pelo formato Flatpak.",
    ],
    improved: [
      "A opção “Importar do Discord” agora fica nas configurações do servidor.",
      "Seu e-mail agora só aparece para você: as outras pessoas dos seus servidores não veem mais o seu endereço.",
      "Ao conectar sua conta ou um servidor do Discord, o navegador mostra para qual conta do Disc Voice ela vai, e só conecta depois que você confirmar.",
      "Mais proteção contra abusos, como muitas mensagens ou tentativas de login seguidas.",
    ],
    fixed: [
      "Quem gerencia cargos não consegue mais dar a si mesmo permissões que não tem, nem mexer nos cargos de quem está acima.",
      "O botão da câmera agora mostra se ela está ligada ou desligada.",
      "No Windows, quem assiste à sua tela não ouve mais a própria voz de volta pelo som compartilhado.",
      "No Linux, o som da tela compartilhada não fica mais fora de sincronia.",
      "No Linux, os sons do app voltaram a tocar e o app abre o navegador corretamente.",
      "O menu de cargos agora abre ao lado do botão.",
    ],
  },
  {
    version: "0.1.0-alpha.3",
    date: "2026-11-27",
    added: [
      "No Linux, agora dá para baixar o Disc Voice direto pelo site, em três formatos: um arquivo que funciona em qualquer distribuição (AppImage), um para Ubuntu, Debian, Mint e Pop!_OS (.deb) e um para Fedora e openSUSE (.rpm).",
    ],
    improved: [
      "Os pacotes .deb e .rpm já instalam tudo o que a chamada de voz e o compartilhamento de tela precisam para funcionar.",
    ],
  },
  {
    version: "0.1.0-alpha.2",
    date: "2026-11-27",
    added: [
      "O Disc Voice chegou ao Linux: baixe um único arquivo, permita que ele seja executado e abra.",
      "Agora você pode reagir às mensagens com emojis.",
      "Mencione alguém com @ para chamar a atenção da pessoa na conversa.",
      "Escolha emojis num seletor, sem precisar decorar nenhum código.",
      "Compartilhe a tela junto com o som do computador e escolha a qualidade da transmissão.",
      "Assista a uma tela compartilhada numa janelinha flutuante enquanto usa outros programas.",
      "No Linux, o Disc Voice também pode ficar aberto em segundo plano, com um ícone perto do relógio.",
    ],
    improved: [
      "Vários ajustes no visual do app.",
    ],
  },
  {
    version: "0.1.0-alpha.1",
    date: "2026-11-26",
    added: [
      "Entre com a sua conta do Google ou do Discord.",
      "Converse em particular com seus amigos e adicione novos amigos.",
      "Veja quem está digitando e quantas mensagens você ainda não leu em cada conversa.",
      "Veja os membros de cada servidor, quem está online e o cargo de cada um.",
      "Envie arquivos e GIFs nas conversas.",
      "Converse por voz nos canais de voz, ligue a câmera, compartilhe a tela e organize os quadros da chamada do seu jeito.",
      "Troque mensagens de texto dentro da sala de voz, sem sair da chamada.",
      "Personalize seu perfil com nome, pronomes, “Sobre mim”, cor do banner e um GIF no avatar ou no banner.",
      "Crie seus próprios temas de cores ou use temas feitos por outras pessoas.",
      "Encontre qualquer opção das configurações pela busca.",
      "Receba avisos de novas mensagens e de quem entra na sala de voz, com sons durante a chamada.",
      "Vincule sua conta do Discord para mostrar o que você está jogando ou ouvindo, trazer seus servidores de lá e mostrar no Discord quando você estiver numa sala de voz.",
      "No Windows, deixe o Disc Voice aberto em segundo plano, com um ícone perto do relógio.",
      "Baixe o instalador para Windows direto pelo site.",
    ],
    improved: [
      "O app ganhou um visual novo, com uma barra de título própria no Windows.",
    ],
    fixed: [
      "Você continua conectado depois de fechar o app.",
      "Arrastar arquivos para a conversa voltou a funcionar no app.",
      "O modelo de tema baixado pelo app agora traz todas as cores.",
    ],
  },
  {
    version: "0.1.0-alpha",
    date: "2026-11-17",
    added: [
      "Crie sua conta no Disc Voice.",
      "Crie servidores e canais para conversar com seus amigos.",
    ],
  },
];

/** "27 de novembro de 2026". */
export function releaseDate(date: string) {
  return new Date(`${date}T12:00:00`).toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric" });
}
