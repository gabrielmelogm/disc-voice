import { formatDate, type Locale } from "@/i18n";

/**
 * What changed in each release, written for the people who use the app (not
 * for developers): simple language, focused on what they can do now, with no
 * technical terms. Shown in Configurações → Novidades, in the app language.
 *
 * Every release adds its entry at the top, with the same version as the
 * package.json (a test checks it) and the release date (YYYY-MM-DD). Each
 * item is written in every language of the app (a test checks it too).
 */
export type ChangeText = Record<Locale, string>;

export interface ChangelogEntry {
  version: string;
  date: string;
  /** Things the user can do now. */
  added?: ChangeText[];
  /** Things that got better. */
  improved?: ChangeText[];
  /** Problems that were solved. */
  fixed?: ChangeText[];
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: "0.1.0-beta.6",
    date: "2026-12-04",
    added: [
      {
        "pt-BR": "Agora, ao clicar em uma notificação, o app abre a conversa direto na mensagem.",
        en: "Clicking a notification now opens the conversation right at the message.",
        es: "Ahora, al hacer clic en una notificación, la app abre la conversación directamente en el mensaje.",
      },
      {
        "pt-BR": "Agora você pode compartilhar a tela também pela versão no navegador.",
        en: "You can now share your screen from the browser version too.",
        es: "Ahora también puedes compartir tu pantalla desde la versión del navegador.",
      },
      {
        "pt-BR": "A versão no navegador agora se adapta ao celular, para você conversar de qualquer lugar.",
        en: "The browser version now adapts to your phone, so you can chat from anywhere.",
        es: "La versión del navegador ahora se adapta al celular, para que puedas conversar desde cualquier lugar.",
      },
      {
        "pt-BR": "Agora você pode destacar uma pessoa na chamada com um clique e ouvir só o áudio da tela compartilhada que está em destaque.",
        en: "You can now spotlight a person in a call with one click and hear only the audio of the shared screen in the spotlight.",
        es: "Ahora puedes destacar a una persona en la llamada con un clic y escuchar solo el audio de la pantalla compartida que está destacada.",
      },
      {
        "pt-BR": "No Linux, com KDE Plasma no Wayland, o overlay agora mostra sobre o jogo quem está na sala de voz e quem está falando.",
        en: "On Linux, with KDE Plasma on Wayland, the overlay now shows over your game who is in the voice room and who is speaking.",
        es: "En Linux, con KDE Plasma en Wayland, el overlay ahora muestra sobre el juego quién está en la sala de voz y quién habla.",
      },
      {
        "pt-BR": "Ao passar o mouse no sinal de cada pessoa na chamada, você vê se a conexão é direta e se usa IPv4 ou IPv6.",
        en: "Hovering over each person's signal in a call now shows whether the connection is direct and whether it uses IPv4 or IPv6.",
        es: "Al pasar el mouse sobre la señal de cada persona en la llamada, ves si la conexión es directa y si usa IPv4 o IPv6.",
      },
    ],
    improved: [
      {
        "pt-BR": "A supressão de ruído, o cancelamento de eco e o ganho automático do microfone agora funcionam de verdade no Linux, e mudar essas opções vale na hora, mesmo durante a chamada.",
        en: "Noise suppression, echo cancellation and automatic microphone gain now really work on Linux, and changing these options takes effect right away, even during a call.",
        es: "La supresión de ruido, la cancelación de eco y la ganancia automática del micrófono ahora funcionan de verdad en Linux, y cambiar estas opciones tiene efecto al instante, incluso durante la llamada.",
      },
      {
        "pt-BR": "No Linux, as chamadas conectam melhor em redes com IPv6 e compartilhar a tela ficou mais confiável.",
        en: "On Linux, calls connect better on IPv6 networks and screen sharing is more reliable.",
        es: "En Linux, las llamadas se conectan mejor en redes con IPv6 y compartir la pantalla es más confiable.",
      },
      {
        "pt-BR": "O app ganhou uma tela de abertura animada e usa menos memória quando fica minimizado na bandeja.",
        en: "The app now has an animated startup screen and uses less memory when minimized to the tray.",
        es: "La app ahora tiene una pantalla de inicio animada y usa menos memoria cuando está minimizada en la bandeja.",
      },
    ],
    fixed: [
      {
        "pt-BR": "No Linux, você pode compartilhar a tela sem precisar abrir \"Ver minha tela\", e as notificações mostram o ícone e a foto de quem enviou.",
        en: "On Linux, you can share your screen without having to open \"Show my screen\", and notifications show the icon and the sender's picture.",
        es: "En Linux, puedes compartir la pantalla sin tener que abrir \"Ver mi pantalla\", y las notificaciones muestran el ícono y la foto de quien envió.",
      },
      {
        "pt-BR": "O overlay nos jogos ficou com o fundo transparente, e os nomes e a marca AO VIVO não quebram mais de linha.",
        en: "The in-game overlay now has a transparent background, and names and the LIVE badge no longer wrap to a new line.",
        es: "El overlay en los juegos ahora tiene el fondo transparente, y los nombres y la marca EN VIVO ya no saltan de línea.",
      },
      {
        "pt-BR": "Os desenhos e cursores aparecem na tela de quem compartilha mesmo com o app minimizado.",
        en: "Drawings and cursors now show on the sharer's screen even with the app minimized.",
        es: "Los dibujos y cursores aparecen en la pantalla de quien comparte incluso con la app minimizada.",
      },
      {
        "pt-BR": "O destaque da chamada não rola mais para os lados, as mensagens diretas aparecem na ordem certa e o status da chamada fica correto.",
        en: "The call spotlight no longer scrolls sideways, direct messages appear in the right order and the call status is shown correctly.",
        es: "El destacado de la llamada ya no se desplaza hacia los lados, los mensajes directos aparecen en el orden correcto y el estado de la llamada se muestra bien.",
      },
      {
        "pt-BR": "Fotos de perfil em retrato não ficam mais esticadas.",
        en: "Portrait profile pictures are no longer stretched.",
        es: "Las fotos de perfil en vertical ya no se ven estiradas.",
      },
    ],
  },
  {
    version: "0.1.0-beta.5",
    date: "2026-12-01",
    added: [
      {
        "pt-BR": "Agora você pode apontar e desenhar na tela que alguém está compartilhando, com caneta, marca-texto e cores. Todos veem o seu cursor com o seu nome.",
        en: "You can now point and draw on a screen someone is sharing, with a pen, a highlighter and colors. Everyone sees your cursor with your name.",
        es: "Ahora puedes señalar y dibujar en la pantalla que alguien está compartiendo, con lápiz, resaltador y colores. Todos ven tu cursor con tu nombre.",
      },
      {
        "pt-BR": "Ao compartilhar a tela, você escolhe quem pode desenhar nela e, no Windows e no Linux, pode ver os cursores e desenhos sobre o seu próprio monitor.",
        en: "When sharing your screen, you choose who can draw on it and, on Windows and Linux, you can see the cursors and drawings on your own monitor.",
        es: "Al compartir tu pantalla, eliges quién puede dibujar en ella y, en Windows y Linux, puedes ver los cursores y dibujos sobre tu propio monitor.",
      },
      {
        "pt-BR": "Agora você pode abrir o chat da sala de voz em uma janela separada.",
        en: "You can now open the voice room chat in a separate window.",
        es: "Ahora puedes abrir el chat de la sala de voz en una ventana aparte.",
      },
      {
        "pt-BR": "Agora você pode usar pressionar para falar, com uma tecla que funciona mesmo com o app em segundo plano, e ajustar a sensibilidade e o volume do microfone e da chamada.",
        en: "You can now use push to talk, with a key that works even when the app is in the background, and adjust the sensitivity and the volume of your microphone and the call.",
        es: "Ahora puedes usar pulsar para hablar, con una tecla que funciona incluso con la app en segundo plano, y ajustar la sensibilidad y el volumen del micrófono y de la llamada.",
      },
      {
        "pt-BR": "Agora você pode mudar o volume de cada pessoa na chamada ou silenciá-la só para você.",
        en: "You can now change the volume of each person in a call or mute them just for you.",
        es: "Ahora puedes cambiar el volumen de cada persona en la llamada o silenciarla solo para ti.",
      },
      {
        "pt-BR": "Quem tem permissão no servidor agora pode silenciar, mover e desconectar pessoas das salas de voz.",
        en: "People with permission on a server can now mute, move and disconnect others from voice rooms.",
        es: "Quienes tienen permiso en el servidor ahora pueden silenciar, mover y desconectar a otras personas de las salas de voz.",
      },
      {
        "pt-BR": "Agora você pode usar o app em português, inglês ou espanhol.",
        en: "You can now use the app in Portuguese, English or Spanish.",
        es: "Ahora puedes usar la app en portugués, inglés o español.",
      },
      {
        "pt-BR": "Agora você pode usar atalhos de teclado para silenciar, ligar a câmera, compartilhar a tela, buscar e abrir Configurações, Amigos e Gerenciar servidores. Dá para trocar as teclas em Configurações → Atalhos.",
        en: "You can now use keyboard shortcuts to mute, turn on your camera, share your screen, search and open Settings, Friends and Manage servers. You can change the keys in Settings → Shortcuts.",
        es: "Ahora puedes usar atajos de teclado para silenciarte, encender la cámara, compartir la pantalla, buscar y abrir Configuración, Amigos y Administrar servidores. Puedes cambiar las teclas en Configuración → Atajos.",
      },
      {
        "pt-BR": "No Windows, um overlay mostra sobre o jogo quem está na sala de voz e quem está falando. Escolha o layout e adicione jogos que não foram detectados em Configurações → Overlay nos jogos. Use Ctrl + ` para mover ou ocultar e Ctrl + Shift + ` para ativar ou desativar; os dois podem ser trocados em Atalhos.",
        en: "On Windows, an overlay shows over your game who is in the voice room and who is speaking. Pick the layout and add games that weren't detected in Settings → In-game overlay. Use Ctrl + ` to move or hide it and Ctrl + Shift + ` to turn it on or off; both can be changed in Shortcuts.",
        es: "En Windows, un overlay muestra sobre el juego quién está en la sala de voz y quién habla. Elige el diseño y agrega juegos que no se detectaron en Configuración → Overlay en los juegos. Usa Ctrl + ` para moverlo u ocultarlo y Ctrl + Shift + ` para activarlo o desactivarlo; ambos se pueden cambiar en Atajos.",
      },
      {
        "pt-BR": "Agora você pode excluir a sua conta e baixar uma cópia dos seus dados em Configurações → Visão geral.",
        en: "You can now delete your account and download a copy of your data in Settings → Overview.",
        es: "Ahora puedes eliminar tu cuenta y descargar una copia de tus datos en Configuración → General.",
      },
    ],
    improved: [
      {
        "pt-BR": "O app ganhou animações nos controles de volume, nos menus, nas dicas dos botões, nas reações e ao arrastar as pessoas na chamada. Se preferir, desligue em Configurações → Aparência → Animações.",
        en: "The app now has animations on volume controls, menus, button tips, reactions and when dragging people around in a call. If you prefer, turn them off in Settings → Appearance → Animations.",
        es: "La app ahora tiene animaciones en los controles de volumen, los menús, las pistas de los botones, las reacciones y al arrastrar a las personas en la llamada. Si lo prefieres, desactívalas en Configuración → Apariencia → Animaciones.",
      },
      {
        "pt-BR": "O app usa menos memória em chamadas com vídeo e depois que alguém para de compartilhar a tela ou a câmera.",
        en: "The app uses less memory in video calls and after someone stops sharing their screen or camera.",
        es: "La app usa menos memoria en las llamadas con video y después de que alguien deja de compartir la pantalla o la cámara.",
      },
    ],
    fixed: [
      {
        "pt-BR": "O GIF do banner no perfil não aparece mais com um canto quadrado.",
        en: "The banner GIF on profiles no longer shows a square corner.",
        es: "El GIF del banner en el perfil ya no aparece con una esquina cuadrada.",
      },
      {
        "pt-BR": "No Windows, atalhos do navegador como imprimir e recarregar a página não disparam mais dentro do app.",
        en: "On Windows, browser shortcuts like printing and reloading the page no longer trigger inside the app.",
        es: "En Windows, los atajos del navegador como imprimir y recargar la página ya no se activan dentro de la app.",
      },
    ],
  },
  {
    version: "0.1.0-beta.4",
    date: "2026-12-01",
    added: [
      {
        "pt-BR": "Agora você pode chamar pessoas para a sala de voz em que está. Os donos de servidor podem escolher quais cargos têm essa permissão.",
        en: "You can now invite people to the voice room you're in. Server owners can choose which roles have this permission.",
        es: "Ahora puedes llamar a otras personas a la sala de voz en la que estás. Los dueños de servidores pueden elegir qué roles tienen este permiso.",
      },
      {
        "pt-BR": "Ao assistir a uma tela compartilhada, você pode deixá-la em destaque com as outras em miniatura, ou parar de receber uma transmissão.",
        en: "When watching a shared screen, you can put it in the spotlight with the others as thumbnails, or stop receiving a stream.",
        es: "Al ver una pantalla compartida, puedes destacarla con las demás en miniatura, o dejar de recibir una transmisión.",
      },
      {
        "pt-BR": "Agora você pode sair de um servidor.",
        en: "You can now leave a server.",
        es: "Ahora puedes salir de un servidor.",
      },
      {
        "pt-BR": "Agora você pode convidar amigos para um servidor, e os convites aparecem como cartões no chat.",
        en: "You can now invite friends to a server, and invites show up as cards in the chat.",
        es: "Ahora puedes invitar a amigos a un servidor, y las invitaciones aparecen como tarjetas en el chat.",
      },
      {
        "pt-BR": "Quem gerencia o servidor agora vê todos os convites, com quem os criou, até quando valem e quantas vezes podem ser usados.",
        en: "People who manage a server now see every invite, with who created it, when it expires and how many times it can be used.",
        es: "Quienes administran el servidor ahora ven todas las invitaciones, con quién las creó, hasta cuándo valen y cuántas veces se pueden usar.",
      },
      {
        "pt-BR": "Agora você pode abrir o perfil das pessoas e ver em qual sala de voz elas estão.",
        en: "You can now open people's profiles and see which voice room they're in.",
        es: "Ahora puedes abrir el perfil de las personas y ver en qué sala de voz están.",
      },
      {
        "pt-BR": "A busca rápida agora encontra conversas, servidores e canais (digite servidor#canal) e aceita comandos começando com /.",
        en: "Quick search now finds conversations, servers and channels (type server#channel) and accepts commands starting with /.",
        es: "La búsqueda rápida ahora encuentra conversaciones, servidores y canales (escribe servidor#canal) y acepta comandos que empiezan con /.",
      },
      {
        "pt-BR": "Agora você pode soltar o chat da sala de voz em uma janela à parte e abrir as conversas em janelas próprias.",
        en: "You can now pop the voice room chat out into its own window and open conversations in separate windows.",
        es: "Ahora puedes separar el chat de la sala de voz en otra ventana y abrir las conversaciones en ventanas propias.",
      },
    ],
    improved: [
      {
        "pt-BR": "O app lembra se você estava mudo ou com o som desligado, mesmo depois de sair da chamada ou reiniciar.",
        en: "The app remembers whether you were muted or deafened, even after leaving the call or restarting.",
        es: "La app recuerda si tenías el micrófono silenciado o el sonido desactivado, incluso después de salir de la llamada o reiniciar.",
      },
      {
        "pt-BR": "As salas de voz podem ser expandidas e recolhidas, e o chat da chamada fica salvo.",
        en: "Voice rooms can be expanded and collapsed, and the call chat is saved.",
        es: "Las salas de voz se pueden expandir y contraer, y el chat de la llamada queda guardado.",
      },
      {
        "pt-BR": "Na lista de membros, quem está fazendo alguma atividade aparece primeiro.",
        en: "In the member list, people who are doing something show up first.",
        es: "En la lista de miembros, quienes están haciendo alguna actividad aparecen primero.",
      },
      {
        "pt-BR": "Os painéis ficaram flutuantes e a caixa de mensagem recebe o foco sozinha, além de outros ajustes no visual.",
        en: "Panels now float and the message box gets focus on its own, along with other visual touches.",
        es: "Los paneles ahora son flotantes y el cuadro de mensaje recibe el foco solo, además de otros ajustes visuales.",
      },
    ],
    fixed: [
      {
        "pt-BR": "Vídeos e emojis coloridos voltaram a funcionar na versão AppImage para Linux.",
        en: "Videos and color emojis work again in the AppImage version for Linux.",
        es: "Los videos y los emojis a color vuelven a funcionar en la versión AppImage para Linux.",
      },
    ],
  },
  {
    version: "0.1.0-beta.3",
    date: "2026-11-30",
    added: [
      {
        "pt-BR": "O Disc Voice agora se chama noxxie, com nome, ícone e cores novos. Suas conversas, servidores e configurações continuam do mesmo jeito.",
        en: "Disc Voice is now called noxxie, with a new name, icon and colors. Your conversations, servers and settings stay just as they were.",
        es: "Disc Voice ahora se llama noxxie, con nombre, ícono y colores nuevos. Tus conversaciones, servidores y configuración siguen igual.",
      },
    ],
    improved: [
      {
        "pt-BR": "O visual do app foi renovado nos temas claro e escuro.",
        en: "The app has a refreshed look in both the light and dark themes.",
        es: "El aspecto de la app se renovó en los temas claro y oscuro.",
      },
      {
        "pt-BR": "O tema do app agora acompanha o do seu sistema, a menos que você escolha outro em Configurações › Temas.",
        en: "The app's theme now follows your system's, unless you choose another one in Settings › Themes.",
        es: "El tema de la app ahora sigue al de tu sistema, a menos que elijas otro en Configuración › Temas.",
      },
    ],
  },
  {
    version: "0.1.0-beta.2",
    date: "2026-11-30",
    added: [
      {
        "pt-BR": "Agora você pode escolher pronomes entre opções prontas nas configurações do perfil.",
        en: "You can now pick your pronouns from ready-made options in your profile settings.",
        es: "Ahora puedes elegir tus pronombres entre opciones listas en la configuración del perfil.",
      },
    ],
    improved: [
      {
        "pt-BR": "As chamadas e as configurações ficaram mais claras e agradáveis de usar.",
        en: "Calls and settings are clearer and nicer to use.",
        es: "Las llamadas y la configuración son más claras y agradables de usar.",
      },
    ],
    fixed: [
      {
        "pt-BR": "Agora você ouve o som de entrada quando entra em uma chamada.",
        en: "You now hear the join sound when you join a call.",
        es: "Ahora escuchas el sonido de entrada cuando te unes a una llamada.",
      },
    ],
  },
  {
    version: "0.1.0-beta.1",
    date: "2026-11-30",
    added: [
      {
        "pt-BR": "Agora você pode fixar mensagens importantes clicando com o botão direito nelas, e ver todas na aba “Fixadas”, no topo do canal.",
        en: "You can now pin important messages by right-clicking them, and see them all in the “Pinned” tab at the top of the channel.",
        es: "Ahora puedes fijar mensajes importantes haciendo clic derecho sobre ellos, y verlos todos en la pestaña “Fijados”, arriba del canal.",
      },
      {
        "pt-BR": "Quem pode gerenciar canais agora consegue renomear ou excluir um canal clicando com o botão direito nele.",
        en: "People who can manage channels can now rename or delete a channel by right-clicking it.",
        es: "Quienes pueden administrar canales ahora pueden cambiar el nombre de un canal o eliminarlo haciendo clic derecho sobre él.",
      },
      {
        "pt-BR": "Ao abrir uma conversa com mensagens não lidas, você volta para onde parou, com uma linha marcando onde começam as novas mensagens.",
        en: "When you open a conversation with unread messages, you're taken back to where you left off, with a line marking where the new messages start.",
        es: "Al abrir una conversación con mensajes sin leer, vuelves a donde te quedaste, con una línea que marca dónde empiezan los mensajes nuevos.",
      },
      {
        "pt-BR": "Agora as mensagens podem ter títulos, listas, citações, texto menor e linhas separadoras.",
        en: "Messages can now have headings, lists, quotes, smaller text and divider lines.",
        es: "Ahora los mensajes pueden tener títulos, listas, citas, texto más pequeño y líneas separadoras.",
      },
    ],
    improved: [
      {
        "pt-BR": "O app agora recebe as versões Beta automaticamente, com as novidades chegando antes.",
        en: "The app now gets Beta versions automatically, so new things reach you sooner.",
        es: "La app ahora recibe las versiones Beta automáticamente, con las novedades llegando antes.",
      },
    ],
    fixed: [
      {
        "pt-BR": "Agora só o dono do servidor e quem recebe a permissão “Gerenciar canais” podem criar, renomear e excluir canais. Para que todos voltem a criar canais, dê essa permissão ao cargo @everyone nas configurações do servidor.",
        en: "Now only the server owner and people with the “Manage channels” permission can create, rename and delete channels. To let everyone create channels again, give this permission to the @everyone role in the server settings.",
        es: "Ahora solo el dueño del servidor y quienes tienen el permiso “Administrar canales” pueden crear, renombrar y eliminar canales. Para que todos vuelvan a crear canales, dale ese permiso al rol @everyone en la configuración del servidor.",
      },
    ],
  },
  {
    version: "0.1.0-alpha.4",
    date: "2026-11-30",
    added: [
      {
        "pt-BR": "Agora você pode responder a uma mensagem específica: a resposta mostra a mensagem original, e um clique leva até ela.",
        en: "You can now reply to a specific message: the reply shows the original message, and one click takes you to it.",
        es: "Ahora puedes responder a un mensaje específico: la respuesta muestra el mensaje original, y un clic te lleva hasta él.",
      },
      {
        "pt-BR": "Clique com o botão direito numa mensagem, numa pessoa ou numa imagem para ver as opções, como responder, reagir, abrir o perfil, enviar mensagem direta ou baixar o arquivo.",
        en: "Right-click a message, a person or an image to see options such as reply, react, open profile, send a direct message or download the file.",
        es: "Haz clic derecho en un mensaje, una persona o una imagen para ver las opciones, como responder, reaccionar, abrir el perfil, enviar un mensaje directo o descargar el archivo.",
      },
      {
        "pt-BR": "Agora você pode baixar imagens, GIFs e vídeos das conversas para a pasta Downloads.",
        en: "You can now download images, GIFs and videos from conversations to your Downloads folder.",
        es: "Ahora puedes descargar imágenes, GIFs y videos de las conversaciones a la carpeta Descargas.",
      },
      {
        "pt-BR": "Os servidores agora têm cargos com cores e permissões, e quem tem permissão pode banir pessoas e apagar mensagens de outros membros.",
        en: "Servers now have roles with colors and permissions, and people with permission can ban others and delete other members' messages.",
        es: "Los servidores ahora tienen roles con colores y permisos, y quienes tienen permiso pueden banear personas y borrar mensajes de otros miembros.",
      },
      {
        "pt-BR": "O dono do servidor pode mudar o nome, a descrição e o ícone do servidor, ou excluí-lo, nas configurações do servidor.",
        en: "The server owner can change the server's name, description and icon, or delete it, in the server settings.",
        es: "El dueño del servidor puede cambiar el nombre, la descripción y el ícono del servidor, o eliminarlo, en la configuración del servidor.",
      },
      {
        "pt-BR": "Organize os seus servidores na nova tela Gerenciar servidores.",
        en: "Organize your servers on the new Manage servers screen.",
        es: "Organiza tus servidores en la nueva pantalla Administrar servidores.",
      },
      {
        "pt-BR": "Continue na chamada enquanto navega pelo app: um aviso verde mostra onde você está e leva de volta para a sala com um clique.",
        en: "Stay in the call while you browse the app: a green banner shows where you are and takes you back to the room with one click.",
        es: "Sigue en la llamada mientras navegas por la app: un aviso verde muestra dónde estás y te lleva de vuelta a la sala con un clic.",
      },
      {
        "pt-BR": "Nas conversas diretas, uma janelinha mostra quem está falando na chamada.",
        en: "In direct conversations, a small window shows who's talking in the call.",
        es: "En las conversaciones directas, una ventanita muestra quién está hablando en la llamada.",
      },
      {
        "pt-BR": "Troque o microfone e a saída de som, ou desligue o áudio, direto pela barra da chamada.",
        en: "Switch your microphone and sound output, or turn off audio, right from the call bar.",
        es: "Cambia el micrófono y la salida de sonido, o desactiva el audio, directo desde la barra de la llamada.",
      },
      {
        "pt-BR": "O app agora se atualiza sozinho quando sai uma versão nova.",
        en: "The app now updates itself when a new version comes out.",
        es: "La app ahora se actualiza sola cuando sale una versión nueva.",
      },
      {
        "pt-BR": "Veja o que mudou em cada versão em Configurações → Novidades.",
        en: "See what changed in each version in Settings → What's new.",
        es: "Mira qué cambió en cada versión en Configuración → Novedades.",
      },
      {
        "pt-BR": "No Linux, agora também dá para instalar o Disc Voice pelo formato Flatpak.",
        en: "On Linux, you can now also install Disc Voice as a Flatpak.",
        es: "En Linux, ahora también puedes instalar Disc Voice en formato Flatpak.",
      },
    ],
    improved: [
      {
        "pt-BR": "A opção “Importar do Discord” agora fica nas configurações do servidor.",
        en: "The “Import from Discord” option is now in the server settings.",
        es: "La opción “Importar de Discord” ahora está en la configuración del servidor.",
      },
      {
        "pt-BR": "Seu e-mail agora só aparece para você: as outras pessoas dos seus servidores não veem mais o seu endereço.",
        en: "Your email is now only shown to you: other people in your servers no longer see your address.",
        es: "Tu correo ahora solo lo ves tú: las demás personas de tus servidores ya no ven tu dirección.",
      },
      {
        "pt-BR": "Ao conectar sua conta ou um servidor do Discord, o navegador mostra para qual conta do Disc Voice ela vai, e só conecta depois que você confirmar.",
        en: "When you connect your Discord account or a Discord server, the browser shows which Disc Voice account it goes to, and only connects after you confirm.",
        es: "Al conectar tu cuenta o un servidor de Discord, el navegador muestra a qué cuenta de Disc Voice va, y solo se conecta después de que confirmes.",
      },
      {
        "pt-BR": "Mais proteção contra abusos, como muitas mensagens ou tentativas de login seguidas.",
        en: "More protection against abuse, like lots of messages or login attempts in a row.",
        es: "Más protección contra abusos, como muchos mensajes o intentos de inicio de sesión seguidos.",
      },
    ],
    fixed: [
      {
        "pt-BR": "Quem gerencia cargos não consegue mais dar a si mesmo permissões que não tem, nem mexer nos cargos de quem está acima.",
        en: "People who manage roles can no longer give themselves permissions they don't have, or change the roles of people above them.",
        es: "Quienes administran roles ya no pueden darse permisos que no tienen, ni cambiar los roles de quienes están por encima.",
      },
      {
        "pt-BR": "O botão da câmera agora mostra se ela está ligada ou desligada.",
        en: "The camera button now shows whether it's on or off.",
        es: "El botón de la cámara ahora muestra si está encendida o apagada.",
      },
      {
        "pt-BR": "No Windows, quem assiste à sua tela não ouve mais a própria voz de volta pelo som compartilhado.",
        en: "On Windows, people watching your screen no longer hear their own voice back through the shared sound.",
        es: "En Windows, quienes ven tu pantalla ya no escuchan su propia voz de vuelta en el sonido compartido.",
      },
      {
        "pt-BR": "No Linux, o som da tela compartilhada não fica mais fora de sincronia.",
        en: "On Linux, the sound of a shared screen no longer gets out of sync.",
        es: "En Linux, el sonido de la pantalla compartida ya no se desincroniza.",
      },
      {
        "pt-BR": "No Linux, os sons do app voltaram a tocar e o app abre o navegador corretamente.",
        en: "On Linux, the app's sounds play again and the app opens the browser correctly.",
        es: "En Linux, los sonidos de la app vuelven a sonar y la app abre el navegador correctamente.",
      },
      {
        "pt-BR": "O menu de cargos agora abre ao lado do botão.",
        en: "The roles menu now opens next to its button.",
        es: "El menú de roles ahora se abre junto al botón.",
      },
    ],
  },
  {
    version: "0.1.0-alpha.3",
    date: "2026-11-27",
    added: [
      {
        "pt-BR": "No Linux, agora dá para baixar o Disc Voice direto pelo site, em três formatos: um arquivo que funciona em qualquer distribuição (AppImage), um para Ubuntu, Debian, Mint e Pop!_OS (.deb) e um para Fedora e openSUSE (.rpm).",
        en: "On Linux, you can now download Disc Voice straight from the website in three formats: a file that works on any distribution (AppImage), one for Ubuntu, Debian, Mint and Pop!_OS (.deb) and one for Fedora and openSUSE (.rpm).",
        es: "En Linux, ahora puedes descargar Disc Voice directo desde el sitio, en tres formatos: un archivo que funciona en cualquier distribución (AppImage), uno para Ubuntu, Debian, Mint y Pop!_OS (.deb) y uno para Fedora y openSUSE (.rpm).",
      },
    ],
    improved: [
      {
        "pt-BR": "Os pacotes .deb e .rpm já instalam tudo o que a chamada de voz e o compartilhamento de tela precisam para funcionar.",
        en: "The .deb and .rpm packages now install everything voice calls and screen sharing need to work.",
        es: "Los paquetes .deb y .rpm ya instalan todo lo que la llamada de voz y la pantalla compartida necesitan para funcionar.",
      },
    ],
  },
  {
    version: "0.1.0-alpha.2",
    date: "2026-11-27",
    added: [
      {
        "pt-BR": "O Disc Voice chegou ao Linux: baixe um único arquivo, permita que ele seja executado e abra.",
        en: "Disc Voice is now on Linux: download a single file, allow it to run and open it.",
        es: "Disc Voice llegó a Linux: descarga un solo archivo, permite que se ejecute y ábrelo.",
      },
      {
        "pt-BR": "Agora você pode reagir às mensagens com emojis.",
        en: "You can now react to messages with emojis.",
        es: "Ahora puedes reaccionar a los mensajes con emojis.",
      },
      {
        "pt-BR": "Mencione alguém com @ para chamar a atenção da pessoa na conversa.",
        en: "Mention someone with @ to get their attention in the conversation.",
        es: "Menciona a alguien con @ para llamar su atención en la conversación.",
      },
      {
        "pt-BR": "Escolha emojis num seletor, sem precisar decorar nenhum código.",
        en: "Pick emojis from a picker, without having to memorize any codes.",
        es: "Elige emojis en un selector, sin tener que memorizar ningún código.",
      },
      {
        "pt-BR": "Compartilhe a tela junto com o som do computador e escolha a qualidade da transmissão.",
        en: "Share your screen along with your computer's sound and choose the stream quality.",
        es: "Comparte la pantalla junto con el sonido de la computadora y elige la calidad de la transmisión.",
      },
      {
        "pt-BR": "Assista a uma tela compartilhada numa janelinha flutuante enquanto usa outros programas.",
        en: "Watch a shared screen in a small floating window while you use other programs.",
        es: "Mira una pantalla compartida en una ventanita flotante mientras usas otros programas.",
      },
      {
        "pt-BR": "No Linux, o Disc Voice também pode ficar aberto em segundo plano, com um ícone perto do relógio.",
        en: "On Linux, Disc Voice can also stay open in the background, with an icon near the clock.",
        es: "En Linux, Disc Voice también puede quedarse abierto en segundo plano, con un ícono cerca del reloj.",
      },
    ],
    improved: [
      {
        "pt-BR": "Vários ajustes no visual do app.",
        en: "Lots of visual touches across the app.",
        es: "Varios ajustes en el aspecto de la app.",
      },
    ],
  },
  {
    version: "0.1.0-alpha.1",
    date: "2026-11-26",
    added: [
      {
        "pt-BR": "Entre com a sua conta do Google ou do Discord.",
        en: "Sign in with your Google or Discord account.",
        es: "Inicia sesión con tu cuenta de Google o de Discord.",
      },
      {
        "pt-BR": "Converse em particular com seus amigos e adicione novos amigos.",
        en: "Chat privately with your friends and add new friends.",
        es: "Conversa en privado con tus amigos y agrega amigos nuevos.",
      },
      {
        "pt-BR": "Veja quem está digitando e quantas mensagens você ainda não leu em cada conversa.",
        en: "See who's typing and how many messages you haven't read yet in each conversation.",
        es: "Mira quién está escribiendo y cuántos mensajes todavía no leíste en cada conversación.",
      },
      {
        "pt-BR": "Veja os membros de cada servidor, quem está online e o cargo de cada um.",
        en: "See the members of each server, who's online and each person's role.",
        es: "Mira los miembros de cada servidor, quién está en línea y el rol de cada uno.",
      },
      {
        "pt-BR": "Envie arquivos e GIFs nas conversas.",
        en: "Send files and GIFs in conversations.",
        es: "Envía archivos y GIFs en las conversaciones.",
      },
      {
        "pt-BR": "Converse por voz nos canais de voz, ligue a câmera, compartilhe a tela e organize os quadros da chamada do seu jeito.",
        en: "Talk in voice channels, turn on your camera, share your screen and arrange the call tiles your way.",
        es: "Habla en los canales de voz, enciende la cámara, comparte la pantalla y organiza los cuadros de la llamada a tu manera.",
      },
      {
        "pt-BR": "Troque mensagens de texto dentro da sala de voz, sem sair da chamada.",
        en: "Send text messages inside the voice room, without leaving the call.",
        es: "Envía mensajes de texto dentro de la sala de voz, sin salir de la llamada.",
      },
      {
        "pt-BR": "Personalize seu perfil com nome, pronomes, “Sobre mim”, cor do banner e um GIF no avatar ou no banner.",
        en: "Customize your profile with your name, pronouns, “About me”, banner color and a GIF as your avatar or banner.",
        es: "Personaliza tu perfil con nombre, pronombres, “Sobre mí”, color del banner y un GIF en el avatar o en el banner.",
      },
      {
        "pt-BR": "Crie seus próprios temas de cores ou use temas feitos por outras pessoas.",
        en: "Create your own color themes or use themes made by other people.",
        es: "Crea tus propios temas de colores o usa temas hechos por otras personas.",
      },
      {
        "pt-BR": "Encontre qualquer opção das configurações pela busca.",
        en: "Find any setting with search.",
        es: "Encuentra cualquier opción de la configuración con la búsqueda.",
      },
      {
        "pt-BR": "Receba avisos de novas mensagens e de quem entra na sala de voz, com sons durante a chamada.",
        en: "Get notified about new messages and people joining the voice room, with sounds during the call.",
        es: "Recibe avisos de mensajes nuevos y de quién entra a la sala de voz, con sonidos durante la llamada.",
      },
      {
        "pt-BR": "Vincule sua conta do Discord para mostrar o que você está jogando ou ouvindo, trazer seus servidores de lá e mostrar no Discord quando você estiver numa sala de voz.",
        en: "Link your Discord account to show what you're playing or listening to, bring your servers over from there and show on Discord when you're in a voice room.",
        es: "Vincula tu cuenta de Discord para mostrar lo que estás jugando o escuchando, traer tus servidores de allá y mostrar en Discord cuando estés en una sala de voz.",
      },
      {
        "pt-BR": "No Windows, deixe o Disc Voice aberto em segundo plano, com um ícone perto do relógio.",
        en: "On Windows, keep Disc Voice open in the background, with an icon near the clock.",
        es: "En Windows, deja Disc Voice abierto en segundo plano, con un ícono cerca del reloj.",
      },
      {
        "pt-BR": "Baixe o instalador para Windows direto pelo site.",
        en: "Download the Windows installer straight from the website.",
        es: "Descarga el instalador para Windows directo desde el sitio.",
      },
    ],
    improved: [
      {
        "pt-BR": "O app ganhou um visual novo, com uma barra de título própria no Windows.",
        en: "The app has a new look, with its own title bar on Windows.",
        es: "La app tiene un aspecto nuevo, con su propia barra de título en Windows.",
      },
    ],
    fixed: [
      {
        "pt-BR": "Você continua conectado depois de fechar o app.",
        en: "You stay logged in after closing the app.",
        es: "Sigues con tu sesión iniciada después de cerrar la app.",
      },
      {
        "pt-BR": "Arrastar arquivos para a conversa voltou a funcionar no app.",
        en: "Dragging files into a conversation works again in the app.",
        es: "Arrastrar archivos a la conversación vuelve a funcionar en la app.",
      },
      {
        "pt-BR": "O modelo de tema baixado pelo app agora traz todas as cores.",
        en: "The theme template downloaded by the app now includes every color.",
        es: "La plantilla de tema que descarga la app ahora trae todos los colores.",
      },
    ],
  },
  {
    version: "0.1.0-alpha",
    date: "2026-11-17",
    added: [
      {
        "pt-BR": "Crie sua conta no Disc Voice.",
        en: "Create your Disc Voice account.",
        es: "Crea tu cuenta en Disc Voice.",
      },
      {
        "pt-BR": "Crie servidores e canais para conversar com seus amigos.",
        en: "Create servers and channels to chat with your friends.",
        es: "Crea servidores y canales para conversar con tus amigos.",
      },
    ],
  },
];

/** The release day in the app language: "27 de novembro de 2026", "November 27, 2026". */
export function releaseDate(date: string) {
  return formatDate(new Date(`${date}T12:00:00`));
}
