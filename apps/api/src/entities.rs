pub mod user {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "users")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        pub email: String,
        pub name: String,
        pub pronouns: String,
        pub bio: String,
        pub banner: String,
        pub password_hash: Option<String>,
        #[sea_orm(unique)]
        pub google_sub: Option<String>,
        pub avatar_url: Option<String>,
        pub created_at: DateTimeUtc,
        /// `google` or `discord`: the account the photo follows; `gif` for
        /// a GIF from Klipy.
        pub avatar_source: Option<String>,
        /// Still frame of a GIF avatar (reduced motion).
        pub avatar_still: Option<String>,
        /// A GIF from Klipy shown as the banner, and its still frame.
        pub banner_gif: Option<String>,
        pub banner_still: Option<String>,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod session {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "sessions")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub token_hash: String,
        pub user_id: Uuid,
        pub expires_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod server {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "servers")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        pub name: String,
        pub owner_id: Uuid,
        pub created_at: DateTimeUtc,
        /// Imported from Discord; otherwise initials are shown.
        pub icon_url: Option<String>,
        pub description: String,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod member {
    use sea_orm::entity::prelude::*;

    /// The owner is `servers.owner_id`; roles are in `member_roles`.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "members")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub server_id: Uuid,
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: Uuid,
        pub joined_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod role {
    use sea_orm::entity::prelude::*;

    /// A server role. The one whose id is the server's is @everyone.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "roles")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        pub server_id: Uuid,
        pub name: String,
        /// `0xRRGGBB`, or none for the default name color.
        pub color: Option<i32>,
        /// Higher is above in the hierarchy; @everyone is 0.
        pub position: i32,
        pub permissions: i64,
        pub created_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod member_role {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "member_roles")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub server_id: Uuid,
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: Uuid,
        #[sea_orm(primary_key, auto_increment = false)]
        pub role_id: Uuid,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod ban {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "bans")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub server_id: Uuid,
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: Uuid,
        pub banned_by: Option<Uuid>,
        pub reason: String,
        pub created_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod invite {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "invites")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub code: Uuid,
        pub server_id: Uuid,
        pub created_by: Uuid,
        pub created_at: DateTimeUtc,
        /// Null when the invite never expires.
        pub expires_at: Option<DateTimeUtc>,
        /// Null when anyone may join with it.
        pub max_uses: Option<i32>,
        /// How many people joined with it.
        pub uses: i32,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod channel {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "channels")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        /// Absent on direct message conversations (`kind == "dm"`).
        pub server_id: Option<Uuid>,
        pub name: String,
        #[sea_orm(column_name = "type")]
        pub kind: String,
        pub created_by: Uuid,
        pub created_at: DateTimeUtc,
        /// `local`, or `discord` for a read-only mirror of a Discord channel.
        pub source: String,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod dm_channel {
    use sea_orm::entity::prelude::*;

    /// The two people of a direct message conversation, with `user_a < user_b`.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "dm_channels")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub channel_id: Uuid,
        pub user_a: Uuid,
        pub user_b: Uuid,
    }
    impl Model {
        /// The person on the other side of the conversation.
        pub fn other(&self, user: Uuid) -> Uuid {
            if self.user_a == user {
                self.user_b
            } else {
                self.user_a
            }
        }
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod message {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "messages")]
    pub struct Model {
        #[sea_orm(primary_key)]
        pub id: i64,
        pub channel_id: Uuid,
        /// Absent on messages imported from Discord.
        pub author_id: Option<Uuid>,
        pub client_id: Uuid,
        pub content: String,
        pub created_at: DateTimeUtc,
        pub discord_id: Option<String>,
        pub discord_author: Option<Json>,
        pub attachments: Json,
        /// When the author last changed the text.
        pub edited_at: Option<DateTimeUtc>,
        /// The message this one answers, in the same channel.
        pub reply_to: Option<i64>,
        /// When the message was pinned to its channel.
        pub pinned_at: Option<DateTimeUtc>,
        pub pinned_by: Option<Uuid>,
        /// `text` for what people write; `member_left` for the notice posted
        /// when the author leaves the server.
        pub kind: String,
        /// The plugin that sent it; `author_id` is then empty.
        pub plugin_id: Option<Uuid>,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod reaction {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "message_reactions")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub message_id: i64,
        #[sea_orm(primary_key, auto_increment = false)]
        pub emoji: String,
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: Uuid,
        pub created_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod file {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "files")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        pub name: String,
        pub content_type: String,
        pub size: i64,
        pub created_at: DateTimeUtc,
        /// Who sent it; null for media copied from Discord.
        pub owner_id: Option<Uuid>,
        /// `local` or `s3`.
        pub storage: String,
        pub width: Option<i32>,
        pub height: Option<i32>,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod discord_account {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "discord_accounts")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub user_id: Uuid,
        #[sea_orm(unique)]
        pub discord_id: String,
        pub username: String,
        pub display_name: Option<String>,
        pub avatar_url: Option<String>,
        pub share_activity: bool,
        pub linked_at: DateTimeUtc,
        pub access_token: Option<String>,
        pub refresh_token: Option<String>,
        pub token_expires_at: Option<DateTimeUtc>,
        /// When the user answered what the integration may use; until then
        /// the app asks them.
        pub consent_at: Option<DateTimeUtc>,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod discord_guild {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "discord_guilds")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub server_id: Uuid,
        #[sea_orm(primary_key, auto_increment = false)]
        pub guild_id: String,
        pub name: String,
        pub icon_url: Option<String>,
        pub linked_by: Uuid,
        pub linked_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod discord_import {
    use sea_orm::entity::prelude::*;

    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "discord_imports")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub channel_id: Uuid,
        pub server_id: Uuid,
        pub guild_id: String,
        pub discord_channel_id: String,
        pub discord_channel_name: String,
        pub phase: String,
        pub status: String,
        pub cursor: Option<String>,
        pub imported: i64,
        pub error: Option<String>,
        pub retry_at: Option<DateTimeUtc>,
        pub created_by: Uuid,
        pub created_at: DateTimeUtc,
        pub synced_at: Option<DateTimeUtc>,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod plugin {
    use sea_orm::entity::prelude::*;

    /// A plugin someone registered with its manifest (see [`crate::plugins`]).
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "plugins")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        /// Who develops it: the only person who may change it.
        pub owner_id: Uuid,
        /// The manifest's `id`, unique across plugins.
        #[sea_orm(unique)]
        pub slug: String,
        /// The manifest's name and icon, kept apart to show messages.
        pub name: String,
        pub icon_url: Option<String>,
        /// The validated manifest.
        pub manifest: Json,
        pub manifest_version: i32,
        /// SHA-256 of the secret; deliveries to the endpoint are signed with it.
        pub secret_hash: String,
        pub created_at: DateTimeUtc,
        pub updated_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}

pub mod plugin_installation {
    use sea_orm::entity::prelude::*;

    /// A plugin installed on a server, with the features the server approved.
    #[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
    #[sea_orm(table_name = "plugin_installations")]
    pub struct Model {
        #[sea_orm(primary_key, auto_increment = false)]
        pub id: Uuid,
        pub plugin_id: Uuid,
        pub server_id: Uuid,
        /// Null when that account no longer exists.
        pub installed_by: Option<Uuid>,
        /// Keys of the approved features, e.g. `["messages.send"]`.
        pub granted_features: Json,
        /// The plugin's version when the features were approved.
        pub approved_version: String,
        /// SHA-256 of the installation's token, which only the plugin has.
        #[sea_orm(unique)]
        pub token_hash: String,
        pub created_at: DateTimeUtc,
    }
    #[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
    pub enum Relation {}
    impl ActiveModelBehavior for ActiveModel {}
}
