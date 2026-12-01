import type { Translation } from "@/i18n";
import type pt from "../pt-BR/auth";

export default {
  signingInWithDiscord: "Iniciando sesión con Discord…",
  signingInWithGoogle: "Iniciando sesión con Google…",
  connecting: "Conectando con noxxie…",
  sessionExpired: "Tu sesión expiró. Vuelve a iniciar sesión para continuar.",
  accountDeleted: "Tu cuenta fue eliminada.",
  backToLogin: "Volver al inicio de sesión",

  continueInBrowser: "Continúa en el navegador…",
  welcome: "Te damos la bienvenida a noxxie",
  introDiscord: "Inicia sesión con Discord para traer tu foto, tu actividad y tus servidores, o usa tu cuenta de Google.",
  introGoogle: "Inicia sesión con tu cuenta de Google para volver a tus comunidades, llamadas y conversaciones.",
  hasInvite: "Tienes una invitación. Inicia sesión para continuar.",
  continueWithDiscord: "Continuar con Discord",
  continueWithGoogle: "Continuar con Google",
  firstTime: "¿Primera vez por aquí? Tu cuenta se crea la primera vez que entras.",
  showcaseTime: "Hoy a las 10:04",
  showcaseMessage: "¿Empezamos la llamada en 5 min?",
  showcaseTitle: "Voz, video y chat en un solo lugar",
  showcaseText: "Crea canales para tu equipo o comunidad y únete a una llamada con un clic.",

  fetchingInvite: "Buscando la invitación…",
  invitedTo: "Recibiste una invitación para unirte a",
  joining: "Uniéndote…",
  acceptInvite: "Aceptar invitación",
  signedInAs: "Te unes como {name}",
  switchAccount: "Cambiar de cuenta",
  notNow: "Ahora no",
  inviteInvalidTitle: "Esta invitación ya no es válida",
  inviteInvalid: "El enlace expiró o no es válido.",
  askForNewInvite: "Pídele uno nuevo a quien te invitó.",
  goToApp: "Ir a noxxie",

  googleNotConfigured: "El inicio de sesión con Google no está configurado en este servidor.",
  googleCanceled: "Se canceló el inicio de sesión con Google.",
  googleDenied: "Google no autorizó el inicio de sesión. Inténtalo de nuevo.",
  googleExpired: "El inicio de sesión con Google expiró. Inténtalo de nuevo.",
  discordExpired: "El inicio de sesión con Discord expiró. Inténtalo de nuevo.",
  invalidResponse: "Respuesta de inicio de sesión no válida. Inténtalo de nuevo.",
  loginExpired: "El inicio de sesión expiró. Vuelve a iniciar sesión.",
} satisfies Translation<typeof pt>;
