import type { Translation } from "@/i18n";
import type pt from "../pt-BR/auth";

export default {
  signingInWithDiscord: "Signing in with Discord…",
  signingInWithGoogle: "Signing in with Google…",
  connecting: "Connecting to noxxie…",
  sessionExpired: "Your session expired. Sign in again to continue.",
  accountDeleted: "Your account was deleted.",
  backToLogin: "Back to sign-in",

  continueInBrowser: "Continue in your browser…",
  welcome: "Welcome to noxxie",
  introDiscord: "Sign in with Discord to bring your photo, your activity and your servers, or use your Google account.",
  introGoogle: "Sign in with your Google account to get back to your communities, calls and chats.",
  hasInvite: "You have an invite. Sign in to continue.",
  continueWithDiscord: "Continue with Discord",
  continueWithGoogle: "Continue with Google",
  firstTime: "First time here? Your account is created the first time you sign in.",
  showcaseTime: "Today at 10:04 AM",
  showcaseMessage: "Shall we start the call in 5 min?",
  showcaseTitle: "Voice, video and chat in one place",
  showcaseText: "Create channels for your team or community and join a call with one click.",

  fetchingInvite: "Looking up the invite…",
  invitedTo: "You've been invited to join",
  joining: "Joining…",
  acceptInvite: "Accept invite",
  signedInAs: "Joining as {name}",
  switchAccount: "Switch account",
  notNow: "Not now",
  inviteInvalidTitle: "This invite is no longer valid",
  inviteInvalid: "The link has expired or is invalid.",
  askForNewInvite: "Ask whoever invited you for a new one.",
  goToApp: "Go to noxxie",

  googleNotConfigured: "Google sign-in isn't set up on this server.",
  googleCanceled: "Google sign-in was canceled.",
  googleDenied: "Google didn't authorize the sign-in. Please try again.",
  googleExpired: "Google sign-in timed out. Please try again.",
  discordExpired: "Discord sign-in timed out. Please try again.",
  invalidResponse: "Invalid sign-in response. Please try again.",
  loginExpired: "Sign-in expired. Please sign in again.",
} satisfies Translation<typeof pt>;
