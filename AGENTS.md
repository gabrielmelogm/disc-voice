# Disc Voice
Esse projeto é um fork não oficial do discord, o objetivo é criar servidores, conversar com amigos e compartilhar a tela.

## Estrutura
apps - Aplicações desenvolvidas
  apps/api - Api do projeto
  apps/desktop - Aplicativo desktop do projeto

infra - Pasta que contém parte de infraestrutura do projeto
  infra/docker - Dockerfile, dockercompose, etc.

## Segurança em toda feature ou correção
Antes de dar uma feature ou um bug por terminado, confira os itens abaixo. Eles saíram das
auditorias de segurança e de produção feitas nas PRs de release. A skill `/release` roda essas
auditorias de novo e aponta o que faltar.

### Limite de requisições (`apps/api/src/rate_limit.rs`)
- Toda rota nova da API precisa de uma regra em `rule()` quando faz pelo menos uma destas coisas:
  - chama um serviço externo ou custa dinheiro (Discord, Klipy, Cloudflare/TURN, bucket, e-mail);
  - cria recursos (servidor, canal, cargo, convite, importação, arquivo);
  - envia evento para outras pessoas (membros do servidor, amigos);
  - apaga ou altera dados de outras pessoas;
  - é pública (não exige sessão).
- Acrescente a rota ao teste `rules_cover_costly_routes`.
- Rotas sem login entram no router `public` de `lib.rs`, que passa pelo limitador. Nunca as
  registre direto no router raiz. Sem sessão, a contagem é por IP, e o `X-Forwarded-For` só é
  aceito do Caddy.
- Limites de referência:

  | Tipo de rota | Limite |
  |---|---|
  | login | 10/60s |
  | enviar mensagem | 10/10s |
  | criar (servidor, canal, DM, convite, amizade) | 10/60s |
  | importação do Discord | 3/60s |
  | ações administrativas (cargos, bans, editar/excluir canal) | 10–30/60s |
  | ações frequentes (reações, fixar) | 20–30/10s |
  | marcar como lida | 120/60s |
  | token de serviço (`/releases/notify`) | 5/60s |

- Realtime (`apps/api/src/realtime.rs`):
  - cada conexão aceita até 300 eventos a cada 10s;
  - eventos repassados para outras pessoas precisam de throttle próprio, como o `typing`;
  - uma conta pode ter no máximo `MAX_CONNECTIONS_PER_USER` (10) conexões abertas;
  - o upgrade de `/realtime` é limitado por IP.

### Permissões e autorização
- Todo handler que recebe um ID (servidor, canal, mensagem, cargo, usuário, convite, arquivo)
  precisa conferir se quem chama é membro, dono ou tem a permissão no servidor **daquele
  recurso**. Faça o mesmo nos eventos de realtime e nos comandos do Tauri.
- O @everyone (`EVERYONE_DEFAULT` em `roles.rs`) nunca recebe por padrão uma permissão que
  apague dados ou afete outros membros.
- Quando uma permissão existente passar a permitir mais coisas (como "Gerenciar canais", que
  antes só criava canais e passou a excluir), revise quem já tem essa permissão. Isso inclui o
  @everyone dos servidores que já existem. Se preciso, crie uma migração e avise a mudança nas
  Novidades do app.
- Os testes de integração (`apps/api/tests/api.rs`) devem cobrir o `403` de quem não tem
  permissão, não só o caminho que dá certo.

### Erros e validação de entrada
- Responda sempre com `ApiError` (`{"error": "..."}` em português). Erros internos passam por
  `ApiError::internal`, que registra o erro no log e devolve uma mensagem genérica.
- Nunca repasse ao cliente mensagens de bibliotecas, do banco ou de serviços externos (Discord,
  Google, Klipy, S3), nem nomes de variáveis de ambiente. Registre o detalhe no log.
- As rejeições do axum (JSON, path ou query malformados, corpo grande demais) já viram respostas
  genéricas em `generic_rejection` (`lib.rs`). Não remova esse middleware, e não crie respostas
  4xx em `text/plain`.
- Limite o tamanho de toda string e de todo array recebido, além do `DefaultBodyLimit`. Valide o
  formato (UUID, snowflake, e-mail) e use tipos e enums em vez de `Value` livre.
- Nunca monte SQL com `format!` ou concatenação: use `from_sql_and_values` com parâmetros.

### Frontend, CSP e arquivos
- Não use `innerHTML` nem `dangerouslySetInnerHTML` com conteúdo de usuário, e aceite só links
  `http(s)`.
- Se o app passar a carregar um host externo novo, atualize a CSP em
  `apps/desktop/src-tauri/tauri.conf.json` (desktop) e em `infra/docker/prod/Caddyfile`
  (cliente web). Prefira listar hosts específicos a usar curingas como `https:`.
- Arquivos que entram no app por qualquer caminho (upload ou importação) passam pelo `check()`
  de `files.rs`.
