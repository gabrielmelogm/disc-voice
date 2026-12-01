//! A plugin's manifest: who it is, where it runs and the features it uses.
//! Every type is closed (`deny_unknown_fields`, enums): a feature that is not
//! in the catalog, or a field the app does not know, rejects the manifest.

use super::features::Feature;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// The only manifest format so far.
pub(crate) const MANIFEST_VERSION: u8 = 1;
/// Most slash commands one plugin may declare.
pub(crate) const MAX_COMMANDS: usize = 25;
/// Most options one command may take.
pub(crate) const MAX_OPTIONS: usize = 10;
/// Most items one plugin may add to the message menu.
pub(crate) const MAX_MESSAGE_ACTIONS: usize = 5;
/// Most characters of a string option; same as a message.
const MAX_OPTION_LENGTH: u32 = 4000;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PluginManifest {
    pub manifest_version: u8,
    /// Stable identifier, e.g. `enquetes`: lowercase letters, digits and
    /// hyphens. It can't change once the plugin exists.
    pub id: String,
    pub name: String,
    /// `MAJOR.MINOR.PATCH`.
    pub version: String,
    pub description: String,
    pub author: Author,
    /// Id of an image the developer sent with `POST /files`, which went
    /// through the same checks as any other file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<Uuid>,
    /// Where the plugin runs; the API delivers each installation's token here.
    /// Only `https`.
    pub endpoint: String,
    pub features: Features,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Author {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

/// The features the plugin uses. Nothing else exists for it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Features {
    #[serde(
        rename = "messages.send",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub messages_send: Option<Grant>,
    #[serde(
        rename = "messages.read",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub messages_read: Option<Grant>,
    #[serde(
        rename = "messages.manage",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub messages_manage: Option<Grant>,
    #[serde(
        rename = "reactions.read",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub reactions_read: Option<Grant>,
    #[serde(
        rename = "reactions.write",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub reactions_write: Option<Grant>,
    #[serde(
        rename = "channels.read",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub channels_read: Option<Grant>,
    #[serde(
        rename = "members.read",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub members_read: Option<Grant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub commands: Option<Vec<Command>>,
    #[serde(
        rename = "ui.messageAction",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub ui_message_action: Option<Vec<MessageAction>>,
}

/// A feature without settings; `reason` is shown on the consent screen.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Grant {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Command {
    pub name: String,
    pub description: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<CommandOption>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum OptionType {
    String,
    Integer,
    Boolean,
    /// A member of the server.
    User,
    Channel,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CommandOption {
    pub name: String,
    #[serde(rename = "type")]
    pub kind: OptionType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub required: bool,
    /// Only for `string`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_length: Option<u32>,
    /// Only for `integer`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct MessageAction {
    pub id: String,
    pub label: String,
}

impl Features {
    /// The declared features, in catalog order, with their reasons.
    pub fn declared(&self) -> Vec<(Feature, Option<&str>)> {
        fn grant(feature: Feature, grant: &Option<Grant>) -> Option<(Feature, Option<&str>)> {
            grant.as_ref().map(|g| (feature, g.reason.as_deref()))
        }
        [
            grant(Feature::MessagesSend, &self.messages_send),
            grant(Feature::MessagesRead, &self.messages_read),
            grant(Feature::MessagesManage, &self.messages_manage),
            grant(Feature::ReactionsRead, &self.reactions_read),
            grant(Feature::ReactionsWrite, &self.reactions_write),
            grant(Feature::ChannelsRead, &self.channels_read),
            grant(Feature::MembersRead, &self.members_read),
            self.commands.as_ref().map(|_| (Feature::Commands, None)),
            self.ui_message_action
                .as_ref()
                .map(|_| (Feature::UiMessageAction, None)),
        ]
        .into_iter()
        .flatten()
        .collect()
    }

    pub fn keys(&self) -> Vec<Feature> {
        self.declared().into_iter().map(|(f, _)| f).collect()
    }
}

/// Why a manifest was refused, in words for the developer.
pub(crate) type Invalid = String;

/// Reads a manifest. serde's own messages name types and positions, so they
/// only go to the log.
pub(crate) fn parse(bytes: &[u8]) -> Result<PluginManifest, Invalid> {
    serde_json::from_slice(bytes).map_err(|error| {
        tracing::debug!(%error, "Manifesto recusado");
        match error.classify() {
            serde_json::error::Category::Data => "O manifesto tem um campo ou uma feature desconhecida, ou falta um campo obrigatório. Confira o formato na documentação.".into(),
            _ => "O manifesto não é um JSON válido.".into(),
        }
    })
}

/// Text from the developer that is shown in the app: no control characters.
fn text(value: &str, field: &str, max: usize) -> Result<(), Invalid> {
    let length = value.trim().chars().count();
    if length == 0 || length > max || value.chars().any(char::is_control) {
        return Err(format!("`{field}` deve ter entre 1 e {max} caracteres."));
    }
    Ok(())
}

/// Identifiers: lowercase ASCII letters, digits, `-` and `_`, starting with a letter.
fn identifier(value: &str, field: &str, max: usize) -> Result<(), Invalid> {
    let valid = !value.is_empty()
        && value.len() <= max
        && value.starts_with(|c: char| c.is_ascii_lowercase())
        && value
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_');
    if !valid {
        return Err(format!(
            "`{field}` deve ter até {max} letras minúsculas, números, hífens ou sublinhados, começando por uma letra."
        ));
    }
    Ok(())
}

fn version(value: &str) -> Result<(), Invalid> {
    let parts: Vec<&str> = value.split('.').collect();
    let valid = value.len() <= 32
        && parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.len() <= 9 && p.chars().all(|c| c.is_ascii_digit()));
    if !valid {
        return Err("`version` deve seguir o formato 1.2.3.".into());
    }
    Ok(())
}

/// Names that never reach the public internet.
fn local_host(domain: &str) -> bool {
    let domain = domain.trim_end_matches('.').to_ascii_lowercase();
    !domain.contains('.')
        || [
            "localhost",
            "local",
            "internal",
            "lan",
            "home.arpa",
            "localdomain",
        ]
        .iter()
        .any(|suffix| domain == *suffix || domain.ends_with(&format!(".{suffix}")))
}

/// A web address the app may link to or call: `https`, a domain name (not an
/// IP address) and no credentials.
fn web_url(value: &str, field: &str) -> Result<reqwest::Url, Invalid> {
    let invalid = || format!("`{field}` deve ser um endereço https com um domínio público.");
    if value.len() > 512 {
        return Err(invalid());
    }
    let url = reqwest::Url::parse(value).map_err(|_| invalid())?;
    let public_domain = url.domain().is_some_and(|d| !local_host(d));
    if url.scheme() != "https"
        || !public_domain
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(invalid());
    }
    Ok(url)
}

/// The endpoint's address, already checked by [`PluginManifest::validate`].
pub(crate) fn endpoint(value: &str) -> Result<reqwest::Url, Invalid> {
    web_url(value, "endpoint")
}

impl PluginManifest {
    /// Checks every limit; the API only keeps manifests that pass.
    pub fn validate(&self) -> Result<(), Invalid> {
        if self.manifest_version != MANIFEST_VERSION {
            return Err(format!("`manifestVersion` deve ser {MANIFEST_VERSION}."));
        }
        if self.id.len() < 3 {
            return Err("`id` deve ter pelo menos 3 caracteres.".into());
        }
        identifier(&self.id, "id", 32)?;
        text(&self.name, "name", 32)?;
        version(&self.version)?;
        text(&self.description, "description", 300)?;
        text(&self.author.name, "author.name", 64)?;
        if let Some(url) = &self.author.url {
            web_url(url, "author.url")?;
        }
        endpoint(&self.endpoint)?;

        let declared = self.features.declared();
        if declared.is_empty() {
            return Err("Declare pelo menos uma feature em `features`.".into());
        }
        for (feature, reason) in &declared {
            if let Some(reason) = reason {
                text(reason, &format!("features.{}.reason", feature.key()), 200)?;
            }
        }
        if let Some(commands) = &self.features.commands {
            if commands.is_empty() || commands.len() > MAX_COMMANDS {
                return Err(format!(
                    "`commands` deve ter entre 1 e {MAX_COMMANDS} comandos."
                ));
            }
            for (i, command) in commands.iter().enumerate() {
                identifier(&command.name, "commands.name", 32)?;
                if commands[..i].iter().any(|c| c.name == command.name) {
                    return Err(format!("O comando `{}` aparece duas vezes.", command.name));
                }
                text(&command.description, "commands.description", 100)?;
                check_options(&command.options)?;
            }
        }
        if let Some(actions) = &self.features.ui_message_action {
            if actions.is_empty() || actions.len() > MAX_MESSAGE_ACTIONS {
                return Err(format!(
                    "`ui.messageAction` deve ter entre 1 e {MAX_MESSAGE_ACTIONS} ações."
                ));
            }
            for (i, action) in actions.iter().enumerate() {
                identifier(&action.id, "ui.messageAction.id", 32)?;
                if actions[..i].iter().any(|a| a.id == action.id) {
                    return Err(format!("A ação `{}` aparece duas vezes.", action.id));
                }
                text(&action.label, "ui.messageAction.label", 40)?;
            }
        }
        Ok(())
    }
}

fn check_options(options: &[CommandOption]) -> Result<(), Invalid> {
    if options.len() > MAX_OPTIONS {
        return Err(format!("Cada comando aceita até {MAX_OPTIONS} opções."));
    }
    for (i, option) in options.iter().enumerate() {
        identifier(&option.name, "options.name", 32)?;
        if options[..i].iter().any(|o| o.name == option.name) {
            return Err(format!("A opção `{}` aparece duas vezes.", option.name));
        }
        if let Some(description) = &option.description {
            text(description, "options.description", 100)?;
        }
        // Required options come first, so the message field can ask in order.
        if option.required && options[..i].iter().any(|o| !o.required) {
            return Err("As opções obrigatórias devem vir antes das opcionais.".into());
        }
        match option.kind {
            OptionType::String => {
                if option.min.is_some() || option.max.is_some() {
                    return Err("`min` e `max` só valem para opções `integer`.".into());
                }
                if option
                    .max_length
                    .is_some_and(|n| n == 0 || n > MAX_OPTION_LENGTH)
                {
                    return Err(format!(
                        "`maxLength` deve ficar entre 1 e {MAX_OPTION_LENGTH}."
                    ));
                }
            }
            OptionType::Integer => {
                if option.max_length.is_some() {
                    return Err("`maxLength` só vale para opções `string`.".into());
                }
                if let (Some(min), Some(max)) = (option.min, option.max) {
                    if min > max {
                        return Err("`min` não pode ser maior que `max`.".into());
                    }
                }
            }
            OptionType::Boolean | OptionType::User | OptionType::Channel => {
                if option.max_length.is_some() || option.min.is_some() || option.max.is_some() {
                    return Err(
                        "`maxLength`, `min` e `max` só valem para opções `string` ou `integer`."
                            .into(),
                    );
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// The example from the issue that designed the plugins (#158).
    fn example() -> Value {
        json!({
            "manifestVersion": 1,
            "id": "enquetes",
            "name": "Enquetes",
            "version": "1.2.0",
            "description": "Crie enquetes nos canais do servidor.",
            "author": { "name": "Fulano", "url": "https://exemplo.dev" },
            "endpoint": "https://enquetes.exemplo.dev/noxxie",
            "features": {
                "messages.send": {},
                "messages.read": { "reason": "Contar os votos das enquetes." },
                "reactions.read": {},
                "commands": [{
                    "name": "enquete",
                    "description": "Cria uma enquete",
                    "options": [
                        { "name": "pergunta", "type": "string", "required": true, "maxLength": 200 },
                        { "name": "duracao", "type": "integer", "min": 1, "max": 1440 }
                    ]
                }],
                "ui.messageAction": [{ "id": "encerrar", "label": "Encerrar enquete" }]
            }
        })
    }

    fn check(value: Value) -> Result<PluginManifest, Invalid> {
        let manifest = parse(value.to_string().as_bytes())?;
        manifest.validate()?;
        Ok(manifest)
    }

    fn with(path: &[&str], value: Value) -> Value {
        let mut manifest = example();
        let mut target = &mut manifest;
        for key in &path[..path.len() - 1] {
            target = &mut target[*key];
        }
        target[path[path.len() - 1]] = value;
        manifest
    }

    #[test]
    fn accepts_the_example_and_lists_its_features() {
        let manifest = check(example()).unwrap();
        assert_eq!(
            manifest.features.keys(),
            vec![
                Feature::MessagesSend,
                Feature::MessagesRead,
                Feature::ReactionsRead,
                Feature::Commands,
                Feature::UiMessageAction
            ]
        );
        assert_eq!(
            manifest.features.declared()[1].1,
            Some("Contar os votos das enquetes.")
        );
        // Stored and read back unchanged.
        let stored = serde_json::to_value(&manifest).unwrap();
        assert_eq!(stored, example());
    }

    #[test]
    fn rejects_unknown_features_and_fields() {
        let unknown_feature = with(&["features", "ui.panel"], json!({}));
        assert!(check(unknown_feature).unwrap_err().contains("desconhecida"));
        let unknown_field = with(&["features", "messages.send", "scope"], json!("all"));
        assert!(check(unknown_field).is_err());
        assert!(check(with(&["extra"], json!(true))).is_err());
        let bad_option = with(
            &["features", "commands"],
            json!([{ "name": "x", "description": "x", "options": [{ "name": "a", "type": "file" }] }]),
        );
        assert!(check(bad_option).is_err());
        assert_eq!(
            parse(b"{").unwrap_err(),
            "O manifesto não é um JSON válido."
        );
    }

    #[test]
    fn needs_a_public_https_endpoint() {
        for endpoint in [
            "http://enquetes.exemplo.dev/noxxie",
            "https://127.0.0.1/noxxie",
            "https://[::1]/noxxie",
            "https://localhost:8443/",
            "https://intranet/",
            "https://api.internal/",
            "https://user:pass@enquetes.exemplo.dev/",
            "ftp://enquetes.exemplo.dev/",
            "javascript:alert(1)",
        ] {
            assert!(
                check(with(&["endpoint"], json!(endpoint))).is_err(),
                "{endpoint}"
            );
        }
        assert!(check(with(&["author", "url"], json!("http://exemplo.dev"))).is_err());
        assert!(check(with(
            &["endpoint"],
            json!("https://plugin.exemplo.dev:8443/x?y=1")
        ))
        .is_ok());
    }

    #[test]
    fn limits_sizes() {
        let command = |name: String| json!({ "name": name, "description": "Faz algo" });
        let many: Vec<Value> = (0..=MAX_COMMANDS)
            .map(|i| command(format!("c{i}")))
            .collect();
        assert!(check(with(&["features", "commands"], json!(many))).is_err());
        let enough: Vec<Value> = (0..MAX_COMMANDS)
            .map(|i| command(format!("c{i}")))
            .collect();
        assert!(check(with(&["features", "commands"], json!(enough))).is_ok());
        let repeated = json!([command("a".into()), command("a".into())]);
        assert!(check(with(&["features", "commands"], repeated)).is_err());
        assert!(check(with(&["features", "commands"], json!([]))).is_err());
        assert!(check(with(&["name"], json!("x".repeat(33)))).is_err());
        assert!(check(with(&["name"], json!("   "))).is_err());
        assert!(check(with(&["description"], json!("a\u{0}b"))).is_err());
        assert!(check(with(&["id"], json!("Enquetes"))).is_err());
        assert!(check(with(&["id"], json!("ab"))).is_err());
        assert!(check(with(&["version"], json!("1.2"))).is_err());
        assert!(check(with(&["manifestVersion"], json!(2))).is_err());
        assert!(check(with(&["features"], json!({}))).is_err());
        let long_reason = with(
            &["features", "messages.read", "reason"],
            json!("x".repeat(201)),
        );
        assert!(check(long_reason).is_err());
    }

    #[test]
    fn checks_command_options() {
        let options = |options: Value| {
            check(with(
                &["features", "commands"],
                json!([{ "name": "x", "description": "x", "options": options }]),
            ))
        };
        assert!(options(json!([{ "name": "a", "type": "string", "min": 1 }])).is_err());
        assert!(options(json!([{ "name": "a", "type": "integer", "maxLength": 3 }])).is_err());
        assert!(options(json!([{ "name": "a", "type": "integer", "min": 5, "max": 1 }])).is_err());
        assert!(options(json!([{ "name": "a", "type": "string", "maxLength": 0 }])).is_err());
        assert!(options(json!([{ "name": "a", "type": "boolean", "max": 1 }])).is_err());
        assert!(options(json!([
            { "name": "a", "type": "user" },
            { "name": "b", "type": "channel", "required": true }
        ]))
        .is_err());
        assert!(options(json!([
            { "name": "b", "type": "channel", "required": true },
            { "name": "a", "type": "user", "description": "Quem" }
        ]))
        .is_ok());
    }
}
