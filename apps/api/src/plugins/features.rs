//! The catalog of what a plugin may do. Each feature says what the plugin may
//! call, which events it receives and how risky it is for the server; the
//! consent screen and the API both read it from here.
//!
//! `PLUGIN_FEATURES` in `packages/shared` lists the same keys (a test checks
//! it).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) enum Feature {
    /// Send, edit and delete its own messages.
    #[serde(rename = "messages.send")]
    MessagesSend,
    /// Read the channels' history.
    #[serde(rename = "messages.read")]
    MessagesRead,
    /// Delete and pin other people's messages.
    #[serde(rename = "messages.manage")]
    MessagesManage,
    #[serde(rename = "reactions.read")]
    ReactionsRead,
    #[serde(rename = "reactions.write")]
    ReactionsWrite,
    #[serde(rename = "channels.read")]
    ChannelsRead,
    /// Names and photos of the members, never their e-mail.
    #[serde(rename = "members.read")]
    MembersRead,
    /// Slash commands in the message field.
    #[serde(rename = "commands")]
    Commands,
    /// Items in a message's menu.
    #[serde(rename = "ui.messageAction")]
    UiMessageAction,
}

/// How much a feature exposes or allows; shown grouped on the consent screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Risk {
    Low,
    Medium,
    /// Only the server's owner may grant it.
    High,
}

impl Feature {
    pub const ALL: [Feature; 9] = [
        Feature::MessagesSend,
        Feature::MessagesRead,
        Feature::MessagesManage,
        Feature::ReactionsRead,
        Feature::ReactionsWrite,
        Feature::ChannelsRead,
        Feature::MembersRead,
        Feature::Commands,
        Feature::UiMessageAction,
    ];

    /// The key in manifests, e.g. `messages.send`.
    pub fn key(self) -> &'static str {
        match self {
            Feature::MessagesSend => "messages.send",
            Feature::MessagesRead => "messages.read",
            Feature::MessagesManage => "messages.manage",
            Feature::ReactionsRead => "reactions.read",
            Feature::ReactionsWrite => "reactions.write",
            Feature::ChannelsRead => "channels.read",
            Feature::MembersRead => "members.read",
            Feature::Commands => "commands",
            Feature::UiMessageAction => "ui.messageAction",
        }
    }

    pub fn risk(self) -> Risk {
        match self {
            Feature::MessagesManage => Risk::High,
            Feature::MessagesRead | Feature::MembersRead => Risk::Medium,
            Feature::MessagesSend
            | Feature::ReactionsRead
            | Feature::ReactionsWrite
            | Feature::ChannelsRead
            | Feature::Commands
            | Feature::UiMessageAction => Risk::Low,
        }
    }

    /// What the feature allows, as the consent screen tells the server.
    pub fn label(self) -> &'static str {
        match self {
            Feature::MessagesSend => "Enviar mensagens nos canais, com o selo Plugin",
            Feature::MessagesRead => "Ler as mensagens dos canais",
            Feature::MessagesManage => "Apagar e fixar mensagens de outras pessoas",
            Feature::ReactionsRead => "Ver as reações das mensagens",
            Feature::ReactionsWrite => "Reagir a mensagens",
            Feature::ChannelsRead => "Ver a lista de canais",
            Feature::MembersRead => "Ver os membros do servidor, com nome e foto (sem e-mail)",
            Feature::Commands => "Adicionar comandos ao campo de mensagem",
            Feature::UiMessageAction => "Adicionar ações ao menu das mensagens",
        }
    }

    /// Realtime events the plugin receives with this feature.
    pub fn events(self) -> &'static [&'static str] {
        match self {
            Feature::MessagesRead => &["message.created", "message.updated", "message.deleted"],
            Feature::ReactionsRead => &["reaction.added", "reaction.removed"],
            Feature::ChannelsRead => &["channel.created", "channel.updated", "channel.deleted"],
            Feature::MembersRead => &["member.joined", "member.left"],
            Feature::Commands | Feature::UiMessageAction => &["interaction.create"],
            Feature::MessagesSend | Feature::MessagesManage | Feature::ReactionsWrite => &[],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_round_trip_through_serde() {
        for feature in Feature::ALL {
            let json = serde_json::to_value(feature).unwrap();
            assert_eq!(json, feature.key());
            assert_eq!(serde_json::from_value::<Feature>(json).unwrap(), feature);
        }
        assert!(serde_json::from_value::<Feature>("ui.panel".into()).is_err());
    }

    #[test]
    fn only_managing_messages_is_high_risk() {
        let high: Vec<_> = Feature::ALL
            .into_iter()
            .filter(|f| f.risk() == Risk::High)
            .collect();
        assert_eq!(high, vec![Feature::MessagesManage]);
    }

    /// The desktop and the SDK read the catalog from `packages/shared`.
    #[test]
    fn typescript_lists_the_same_features() {
        let source = include_str!("../../../../packages/shared/src/index.ts");
        let start = source
            .find("export const PLUGIN_FEATURES = [")
            .expect("PLUGIN_FEATURES in packages/shared");
        let list = &source[start..];
        let list = &list[list.find('[').unwrap() + 1..list.find(']').unwrap()];
        let keys: Vec<&str> = list
            .split(',')
            .map(|key| key.trim().trim_matches('"'))
            .filter(|key| !key.is_empty())
            .collect();
        let expected: Vec<&str> = Feature::ALL.iter().map(|f| f.key()).collect();
        assert_eq!(keys, expected);
    }
}
