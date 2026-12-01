---
name: release
description: Cria uma release do Disc Voice no GitHub. Pergunta o estágio (alpha, beta ou stable; padrão alpha), calcula a próxima versão SemVer pelos commits convencionais desde a última release, abre uma PR `release(<estágio>): vX.Y.Z` que só muda a versão nos package.json, Cargo.toml e README e acrescenta as Novidades da versão ao changelog do app, espera o usuário revisar e dar merge e então publica a release, cujo workflow gera o instalador do Windows e os pacotes do Linux (AppImage, .deb, .rpm e Flatpak) e os envia ao bucket do site. Use quando pedirem para criar, publicar ou lançar uma release/versão.
argument-hint: "[alpha|beta|stable]"
---

# Release no GitHub

O fluxo tem duas fases, porque `main` só recebe mudanças por PR:

1. **PR de versão**: `release(<estágio>): v<versão>`, só com a versão nova nos manifestos e
   no README e a entrada da versão nas Novidades do app (`changelog.ts`). A skill abre a PR,
   faz as auditorias e aguarda o usuário revisar e dar merge.
2. **Release**: quando o usuário rodar `/release` após o merge, a skill cria a release
   no commit do merge.

Se a sessão acabar antes do merge, rodar `/release` de novo retoma: o script detecta que a
versão já está em `main` sem release (`pendingOnMain`) e vai direto para a fase 2.

No OpenCode, `/release` é um comando local em `.opencode/commands/release.md` que carrega
esta skill. Use `question` para decisões do usuário e `skill` com o ID exato para carregar
as auditorias. Use como `<scratchpad>` um diretório temporário fora do repositório
(no Windows, prefira `C:\Users\Gabriel\AppData\Local\Temp\opencode`).

O que roda no GitHub em cada passo:

- **Merge da PR de versão** (push em `main` com commit `release(`): só os **testes** de
  `api.yml`, `website.yml` e `desktop.yml`. O deploy da API e a imagem do site são pulados.
  Por isso o título da PR (que vira a mensagem do squash) precisa começar com `release(`.
- **Release publicada** (pela skill ou à mão na aba Releases): `desktop.yml` roda os testes
  de novo no Windows e no Linux, gera os pacotes (`build-windows`; `build-linux`, com AppImage,
  `.deb` e `.rpm`; `build-flatpak`, que reempacota o `.deb`) e o job `publish`:
  - anexa à release `DiscVoice_<versão>_x64-setup.exe`, `DiscVoice_<versão>_x86_64.AppImage`,
    `DiscVoice_<versão>_amd64.deb`, `DiscVoice_<versão>_x86_64.rpm` e
    `DiscVoice_<versão>_x86_64.flatpak`, junto com um `SHA256SUMS` de todos;
  - envia os pacotes ao bucket em `releases/v<versão>/`;
  - atualiza `releases/latest/`, que o botão de download do site usa, quando a release é
    stable ou quando ainda não existe nenhuma stable (fase alpha), e nunca com uma versão mais
    antiga que a mais nova;
  - acrescenta às notas a seção "Qual arquivo baixar?", com a tabela de downloads e o hash.

**Antes de abrir a PR, peça a confirmação explícita do usuário.** O merge da PR, feito por ele,
é a aprovação para publicar a release. Não é preciso perguntar de novo, a não ser que a fase
2 comece numa nova execução de `/release`.

## 1. Calcular a versão

```powershell
git fetch origin --tags --quiet
node .claude/skills/release/next-version.mjs --channel <estágio> --target origin/main --notes-out "<scratchpad>\release-notes.md"
```

Na primeira rodada, use `--channel alpha` só para ver se há `pendingOnMain`. Se houver, pule
para a **fase 2**: o estágio vem da própria versão (campo `channel`), sem perguntar.

Se não houver, pergunte o estágio. Se o argumento da skill já for `alpha`, `beta` ou
 `stable`, use-o. Senão, pergunte com `question` ("Qual o estágio do projeto para esta
release?") e rode o script de novo com o estágio escolhido:

- **alpha (Recomendado)**: pré-release, o padrão por enquanto
- **beta**: pré-release
- **stable**: release estável (vira a "Latest" e atualiza o download do site)

O script só lê git e gh. Ele devolve um JSON com `lastRelease`, `bump`, `tag`, `channel`,
`prerelease`, `pendingOnMain`, `commits`, `warnings` e `notes`. Estas são as regras que ele
aplica:

- **Commits convencionais** (`tipo(escopo)!: descrição`):
  - `feat` ou `feature` → minor
  - `fix` ou `perf` → patch
  - `!` no tipo ou `BREAKING CHANGE:` no corpo → major
  - Outros tipos (`chore`, `docs`, `ci`…) entram nas notas, mas não sobem a versão.
  - Commits `release(...)` ficam de fora das notas.
- **SemVer**: o bump é medido desde a última release **stable** (ou desde o início, se não
  houver). Enquanto a versão for `0.x`, uma quebra sobe só o minor.
- **Pré-releases**: `X.Y.Z-alpha.N` ou `X.Y.Z-beta.N`. `X.Y.Z` é a próxima versão estável, e
  `N` aumenta dentro do mesmo canal. A tag antiga `Alpha` (título `v0.1.0-alpha`) conta como
  `alpha.0`.
- **Notas**: só os commits desde a última release, de qualquer canal.

Se `bump` vier `none` (só commits sem impacto na versão), avise o usuário e pergunte se deve
forçar com `--bump patch|minor|major`. Se houver outros `warnings`, mostre-os e resolva antes
de seguir. Por exemplo, se a tag já existe, não a sobrescreva.

## 2. Fase 1: PR de versão

**Confirmar.** Mostre um resumo curto: a última release → a nova versão, o tipo de bump e os
 commits que o causaram, e as notas. Pergunte com `question` se pode abrir a PR. Aceite
ajustes na versão antes de seguir.

**Branch a partir de `main`.** A árvore precisa estar limpa: arquivos rastreados modificados
bloqueiam, e arquivos não rastreados não importam porque não entram no commit.

```powershell
git switch -c release/v<versão> origin/main
node .claude/skills/release/bump-version.mjs --version <versão>
```

O `bump-version.mjs` troca a versão atual (a do `package.json` da raiz) pela nova nestes
arquivos:

- `package.json` da raiz e dos workspaces, e `package-lock.json`
- `apps/desktop/src-tauri/tauri.conf.json`
- os `Cargo.toml` dos membros do workspace Rust, e `Cargo.lock`
- `README.md`: o texto e os badges do shields.io, onde `-` vira `--`

**Novidades do app.** Acrescente no topo de `CHANGELOG`, em `apps/desktop/src/lib/changelog.ts`,
a entrada da nova versão (a mesma do `package.json`) com a data de hoje (`YYYY-MM-DD`). Ela
aparece em Configurações → Novidades e é escrita para quem usa o app, a partir das notas:

- Português simples, sem termos técnicos ("endpoint", "refactor", "PR", "realtime", "CI",
  "bucket", nomes de bibliotecas…) e sem números de PR ou commit.
- Diga o que a pessoa pode fazer agora: "Agora você pode reagir às mensagens com emojis", e não
  "Reações em mensagens".
- Separe em `added` (Novo), `improved` (Melhorias) e `fixed` (Correções). Deixe de fora o que
  não muda nada para quem usa o app (CI, testes, infraestrutura, skills).

Se a release não tiver nenhuma mudança visível, escreva uma melhoria genérica ("Ajustes para o
app ficar mais estável."). O teste `changelog.test.ts` falha se a entrada do topo não for da
versão do `package.json`.

O `bump-version.mjs` imprime a lista de arquivos alterados. Confira se `git status --short`
mostra só esses arquivos e o `changelog.ts`, e se os locks continuam válidos:

```powershell
cargo metadata --locked --format-version 1 --no-deps | Out-Null; $LASTEXITCODE
npm ls --workspaces --depth 0 | Out-Null; $LASTEXITCODE
```

**Commit, push e PR.** Adicione só os arquivos listados pelo script e o `changelog.ts` (nunca
use `git add -A`).
O título da PR e a mensagem do commit seguem o formato `release(<estágio>): v<versão>`, por
exemplo `release(alpha): v0.1.0-alpha.1`.

```powershell
git add <arquivos listados>
git commit -m "release(<estágio>): v<versão>"
git push -u origin release/v<versão>
gh pr create --base main --head release/v<versão> --title "release(<estágio>): v<versão>" --body-file "<scratchpad>\release-notes.md"
```

Guarde o link da PR para repassá-lo junto com o resultado das auditorias.

**Depois de abrir a PR**, rode as duas auditorias abaixo, compartilhe o resultado e encerre
esta execução esperando a revisão humana; não faça polling nem acompanhe o merge. Peça ao
usuário para rodar `/release` novamente após dar merge. Na retomada, se `pendingOnMain`
estiver presente, siga para a fase 2 com a confirmação exigida para uma nova execução.
Se a PR tiver sido fechada sem merge, não publique nada; avise o usuário.

**Auditoria de segurança (obrigatória).** Logo depois de abrir a PR, sempre
carregue a skill `security-audit` com `skill({ "id": "security-audit" })` e execute seu
procedimento usando o número da PR, ainda na branch `release/v<versão>`. Ela audita o código sem modificar
nada e publica o resultado como comentário na PR. Não é preciso pedir confirmação: o usuário
já aprovou abrir a PR. Se ela apontar achados Críticos ou Altos, avise o usuário antes do
merge; a decisão de mergear continua sendo dele.

**Preparação para produção (obrigatória).** Depois da auditoria, carregue a skill
`production-readiness` com `skill({ "id": "production-readiness" })` e execute seu
procedimento usando o número da PR. Ela não altera arquivos: comenta na PR as configurações de hospedagem e
as mudanças de código que faltam para produção. Passe ao usuário o resumo e o link dos dois
comentários.

Não acompanhe os checks de CI do merge: eles só testam. A release roda os testes de novo
antes de gerar o instalador.

## 3. Fase 2: publicar a release (versão já em `main`)

Rode `git fetch origin --tags --quiet` e o `next-version.mjs` de novo (com `--notes-out`). Use
a `tag`, o `channel` e as `notes` de `pendingOnMain`: os commits `release(...)` ficam de fora
das notas, e o link de comparação já aponta para a nova tag.

Como a fase 2 começa numa nova execução de `/release`, mostre a tag e as notas e pergunte
com `question`. As opções são "Publicar", "Criar
como rascunho" e "Cancelar".

Crie a tag no commit do merge da PR de versão, e não num `main` que pode ter andado:

```powershell
$sha = gh pr view <número> --json mergeCommit -q .mergeCommit.oid   # ou: git log -1 --format=%H --grep '^release(' origin/main
gh release create v<versão> --target $sha --title v<versão> --notes-file "<scratchpad>\release-notes.md" <flags>
```

- alpha ou beta: `--prerelease`
- stable: `--latest`
- rascunho: acrescente `--draft`. O workflow só roda quando a release for publicada.

Não escreva a seção de downloads nas notas: o workflow a acrescenta depois de anexar o
instalador.

Depois, passe ao usuário o link da release e o run do workflow, sem ficar acompanhando o
build:

```powershell
gh run list --workflow desktop.yml --event release --limit 1
```
