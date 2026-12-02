<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/brand/noxxie-mark.svg" />
    <img src="public/brand/noxxie-mark-light.svg" alt="Logo do noxxie" width="120" />
  </picture>
</p>

<h1 align="center">noxxie</h1>

<p align="center">
  <strong>Seu espaço para amigos e comunidades.</strong><br />
  Crie servidores, converse por canais de texto e cuide do seu áudio e vídeo —<br />
  tudo em português e direto no seu Windows, Linux ou Mac.
</p>

<p align="center">
  <a href="https://github.com/gabrielmelogm/noxxie/releases"><img src="https://img.shields.io/badge/Baixar%20para%20Windows-0.1.0--beta.5-D4F542?style=for-the-badge&amp;logo=windows11&amp;logoColor=1B1B1B" alt="Baixar para Windows" /></a>
  <a href="https://github.com/gabrielmelogm/noxxie/releases"><img src="https://img.shields.io/badge/Baixar%20para%20Linux-AppImage-D4F542?style=for-the-badge&amp;logo=linux&amp;logoColor=1B1B1B" alt="Baixar para Linux (AppImage)" /></a>
  <a href="https://github.com/gabrielmelogm/noxxie/releases"><img src="https://img.shields.io/badge/Baixar%20para%20macOS-.dmg-D4F542?style=for-the-badge&amp;logo=apple&amp;logoColor=1B1B1B" alt="Baixar para macOS (.dmg)" /></a>
  <a href="DOCS.md"><img src="https://img.shields.io/badge/Documenta%C3%A7%C3%A3o-DOCS.md-242424?style=for-the-badge&amp;logo=readthedocs&amp;logoColor=white" alt="Documentação" /></a>
  <a href="https://github.com/gabrielmelogm/noxxie/issues/new"><img src="https://img.shields.io/badge/Reportar%20bug-Abrir%20issue-f397aa?style=for-the-badge&amp;logo=github&amp;logoColor=1B1B1B" alt="Reportar bug" /></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/vers%C3%A3o-0.1.0--beta.5-D4F542?style=flat-square" alt="Versão 0.1.0-beta.5" />
  <img src="https://img.shields.io/badge/Windows-10%2F11%20x64-0078D4?style=flat-square&amp;logo=windows11&amp;logoColor=white" alt="Windows 10/11 x64" />
  <img src="https://img.shields.io/badge/Linux-AppImage%20x86__64-FCC624?style=flat-square&amp;logo=linux&amp;logoColor=black" alt="Linux AppImage x86_64" />
  <img src="https://img.shields.io/badge/macOS-13%2B%20Apple%20Silicon%20%7C%20Intel-000000?style=flat-square&amp;logo=apple&amp;logoColor=white" alt="macOS 13+ Apple Silicon e Intel" />
  <img src="https://img.shields.io/badge/Web-navegador-4D5E0A?style=flat-square&amp;logo=googlechrome&amp;logoColor=white" alt="Web no navegador" />
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?style=flat-square&amp;logo=tauri&amp;logoColor=white" alt="Tauri 2" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&amp;logo=react&amp;logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/Rust-stable-000000?style=flat-square&amp;logo=rust&amp;logoColor=white" alt="Rust" />
</p>

---

## 🎧 Um lugar para a sua comunidade

O **noxxie** reúne contas, servidores com convites, canais de texto e ferramentas
de voz e vídeo em um aplicativo desktop feito com **Tauri 2, React, TypeScript e Rust**.
A interface é toda em português e o áudio nativo usa **WASAPI/CPAL** no Windows,
**PulseAudio/PipeWire** no Linux e **CoreAudio** no macOS para funcionar de verdade com seus dispositivos.

| | |
|:--|:--|
| 👤 **Contas e sessões** | Login com **Google** (OAuth 2.0 com PKCE). Sessão revogável que continua ativa ao reabrir o app e expira após 30 dias sem uso. |
| 🏠 **Servidores e convites** | Crie seu servidor, compartilhe um convite e entre em comunidades pelo link ou pelo app. |
| 💬 **Canais de texto** | Mensagens em tempo real, histórico no PostgreSQL e reenvio sem duplicação. |
| 🎧 **Canais de voz** | Chamadas WebRTC ponto a ponto, participantes ao vivo, mute, controle de áudio recebido e reconexão. |
| 🎙️ **Microfone** | Teste a entrada, veja o pico capturado e o nível em **dBFS** antes de entrar em uma conversa. |
| 🔊 **Saída de áudio** | Toque um tom de 440 Hz na saída escolhida e ouça a última gravação no mesmo dispositivo. |
| 📷 **Webcam** | Prévia com resolução, taxa de quadros e opção de espelhamento, com permissões tratadas no WebView2 (Windows), pelo portal de câmera (Linux) ou pelo macOS. |

Ao criar um canal, escolha **Texto** ou **Voz**. As chamadas continuam enquanto você navega pela comunidade. Para conectar participantes em redes diferentes, consulte a [configuração de STUN/TURN](DOCS.md#stun-e-turn).

---

## 🖥️ Plataformas e instalação

**Versão atual:** `0.1.0-beta.5`

| Plataforma | Instalação | Disponibilidade |
|:--|:--|:--|
| **Windows 10/11 (x64)** | Instalador **`.exe` (NSIS)** | ✅ App completo |
| **Linux (x86_64)** | **AppImage** sem instalação, `.deb`, `.rpm` ou **Flatpak** | ✅ App completo (novo) |
| **Web** | Nenhuma — abra no navegador | ✅ Mesma conta e servidores |
| **macOS 13+ (Apple Silicon ou Intel)** | **`.dmg`** | ✅ App completo (novo; compartilhar tela requer macOS 14) |

> [!IMPORTANT]
> O aplicativo desktop existe para **Windows 10/11 de 64 bits**, **Linux x86_64** e **macOS 13
> ou mais recente** (Apple Silicon e Intel). No Linux, webcam e compartilhamento de tela passam
> pelos portais do sistema (PipeWire) e o áudio pelo PulseAudio/PipeWire. No macOS, o
> compartilhamento de tela usa o seletor do sistema (ScreenCaptureKit, macOS 14+).

### Instalar no Windows

1. **Baixe o instalador** `noxxie_0.1.0-beta.5_x64-setup.exe` na página de
   [Releases](https://github.com/gabrielmelogm/noxxie/releases) ou pelo botão de download
   do [site](https://noxxie.io). O arquivo `SHA256SUMS` da release
   serve para conferir o download.
2. **Execute o `.exe`** e siga o assistente de instalação. O WebView2 é baixado
   automaticamente caso ainda não esteja presente.
3. **Abra o noxxie**, crie sua conta e comece a montar sua comunidade.

### Usar no Linux

1. **Baixe o AppImage** `noxxie_0.1.0-beta.5_x86_64.AppImage` na página de
   [Releases](https://github.com/gabrielmelogm/noxxie/releases). O `SHA256SUMS` da release
   também lista o AppImage.
2. **Dê permissão de execução** e abra: `chmod +x noxxie_*.AppImage && ./noxxie_*.AppImage`.
   Funciona em distros com glibc 2.35 ou mais nova (Ubuntu 22.04, Fedora 36, Debian 12 em diante).
3. **Ícone na bandeja:** no GNOME, instale a extensão AppIndicator. Se a janela ficar em
   branco (comum com placas NVIDIA), abra com `WEBKIT_DISABLE_DMABUF_RENDERER=1`.

**Prefere Flatpak?** Baixe `noxxie_0.1.0-beta.5_x86_64.flatpak` na mesma página e instale com
`flatpak install --user ./noxxie_*.flatpak` (o runtime do GNOME vem do Flathub). Quando sai
uma versão nova, o app avisa e o botão de atualização baixa o novo `.flatpak`: abra o arquivo
para atualizar, sem perder a conta nem as configurações.

### Instalar no macOS

1. **Baixe o `.dmg`** da sua arquitetura na página de
   [Releases](https://github.com/gabrielmelogm/noxxie/releases) ou pelo
   [site](https://noxxie.io): `noxxie_*_aarch64.dmg` para Macs com Apple Silicon (M1 em diante)
   ou `noxxie_*_x64.dmg` para Macs com Intel.
2. **Abra o `.dmg`** e arraste o noxxie para **Aplicativos**.
3. **Primeira abertura:** o app ainda não é notarizado pela Apple. Abra-o uma vez, vá em
   **Ajustes do Sistema → Privacidade e Segurança** e clique em **Abrir Mesmo Assim** (ou rode
   `xattr -dr com.apple.quarantine /Applications/noxxie.app`).
4. Na primeira chamada, o macOS pede acesso ao **microfone** e à **câmera**. Para compartilhar
   a tela (macOS 14+), escolha o que mostrar no seletor do sistema.

Os pacotes também podem ser gerados localmente. No Windows:

```powershell
npm ci
npm run build:windows
```

O instalador fica em `target/release/bundle/nsis/`. No Linux, com as bibliotecas de sistema
instaladas (veja a [documentação](DOCS.md#executar-no-linux)):

```bash
npm ci
npm run build:appimage
```

O AppImage fica em `target/release/bundle/appimage/` (`npm run build:linux` gera `.deb` e
`.rpm`). No macOS, com o Xcode Command Line Tools instalado, `npm run build:mac` gera o `.app`
e o `.dmg` em `target/release/bundle/`. Os requisitos completos de desenvolvimento estão na
[documentação](DOCS.md#executar-no-windows).

### Usar a versão web

Com Docker e Node.js instalados, na raiz do projeto:

```powershell
Copy-Item .env.example .env
npm ci
npm run services:up
```

Depois abra **<http://localhost:3001>**. No Linux, use `cp .env.example .env`.
A versão web compartilha a mesma API, contas, servidores e canais do aplicativo desktop.

---

## 🐞 Encontrou um bug?

Toda ajuda é bem-vinda! Antes de abrir uma issue:

- 🔍 Procure nas [issues existentes](https://github.com/gabrielmelogm/noxxie/issues)
  para evitar relatos duplicados.
- ⬆️ Confirme se o problema acontece na versão mais recente (**0.1.0-beta.5**).
- 🧪 Se possível, tente reproduzir o bug mais de uma vez.

### Como abrir uma issue

1. Acesse **[Nova issue](https://github.com/gabrielmelogm/noxxie/issues/new)**.
2. Use um título claro e descritivo, como `[Bug] Microfone não aparece após conectar via USB`.
3. Descreva o que aconteceu com o máximo de detalhes: passos para reproduzir, comportamento
   esperado e comportamento atual.
4. Informe a **versão do noxxie** (`0.1.0-beta.5`), o sistema (versão do Windows, distro Linux e desktop ou versão do macOS), o modelo do
   microfone, da saída de áudio ou da webcam quando o problema for relacionado a dispositivos.
5. Anexe prints, vídeos ou logs que ajudem a entender o problema.
6. Clique em **Submit new issue** e acompanhe as respostas.

Você pode copiar este modelo para o corpo da issue:

```markdown
## Descrição do bug
Uma descrição curta e clara do que aconteceu.

## Como reproduzir
1. Abra o noxxie
2. Vá em '...'
3. Clique em '...'
4. Veja o erro

## Comportamento esperado
O que deveria ter acontecido.

## Comportamento atual
O que realmente aconteceu.

## Ambiente
- Versão do noxxie: 0.1.0-beta.5
- Sistema: Windows 10/11 (build), Linux (distro, versão e desktop, ex.: Ubuntu 24.04 GNOME) ou macOS (versão e chip, ex.: 15.2 M2)
- Microfone/saída/webcam (se aplicável):
- Versão instalada ou versão web:

## Evidências
Prints, vídeos ou logs relevantes.
```

> [!WARNING]
> Nunca inclua **senhas**, **tokens de sessão**, **códigos de convite** ou outros dados
> pessoais na issue. Essas informações são sensíveis.

Sugestões e ideias de novas funcionalidades também são bem-vindas na
[página de issues](https://github.com/gabrielmelogm/noxxie/issues).

---

## 📚 Documentação

| Documento | Conteúdo |
|:--|:--|
| 📖 [DOCS.md](DOCS.md) | Guia completo de contas, servidores, canais, convites e banco de dados |
| 🎙️ [Testes de dispositivos](DOCS.md#testes-de-dispositivos) | Microfone, saída de áudio e webcam na prática |
| 🪟 [Executar no Windows](DOCS.md#executar-no-windows) | Requisitos, desenvolvimento e geração do instalador |
| 🐧 [WSL ou Linux](DOCS.md#desenvolvimento-no-wsl-ou-linux) | Como rodar a API e a versão web |
| 🧪 [Testes automatizados](DOCS.md#desenvolvimento-e-testes-automatizados) | Comandos de verificação e testes da API |
| 🏗️ [Estrutura](DOCS.md#estrutura) | Organização do monorepo, API, desktop e motor de áudio |

---

<p align="center">
  <img src="public/app-icon.png" alt="" width="40" />
  <br />
  <sub><strong>noxxie</strong> · versão 0.1.0-beta.5 · feito com Tauri, React, Rust e TypeScript</sub><br />
  <sub>Projeto independente, sem vínculo com o Discord.</sub>
</p>
