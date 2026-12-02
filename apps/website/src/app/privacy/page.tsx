import type { Metadata } from "next";
import Link from "next/link";
import { ContactLink, LegalPage, type LegalSection } from "@/components/LegalPage";

export const metadata: Metadata = {
  title: "Política de Privacidade — noxxie",
  description: "Quais dados o noxxie coleta, para que usa, com quem compartilha e como você exerce seus direitos.",
  alternates: { canonical: "/privacy" },
};

const SECTIONS: LegalSection[] = [
  {
    id: "quem-somos",
    title: "Quem somos",
    body: (
      <>
        <p>
          O noxxie é um aplicativo de comunicação, em versão beta, para criar servidores, conversar por texto e voz e
          compartilhar a tela com amigos. Ele é mantido pela <strong>equipe noxxie</strong>, que é a controladora dos
          dados pessoais tratados no app e neste site, nos termos da Lei Geral de Proteção de Dados (Lei nº 13.709/2018,
          a &quot;LGPD&quot;).
        </p>
        <p>
          O noxxie é um projeto independente e <strong>não tem qualquer vínculo com o Discord Inc.</strong> Para falar
          com a gente sobre privacidade, escreva para <ContactLink />.
        </p>
      </>
    ),
  },
  {
    id: "dados-coletados",
    title: "Dados que coletamos",
    body: (
      <>
        <h3>Dados da conta</h3>
        <p>Você entra no noxxie com uma conta Google ou Discord. Desses serviços, recebemos:</p>
        <ul>
          <li><strong>Google:</strong> identificador da conta, e-mail verificado, nome e foto de perfil.</li>
          <li><strong>Discord:</strong> identificador da conta, nome de usuário, nome de exibição, avatar e e-mail verificado.</li>
        </ul>
        <p>Nunca recebemos nem guardamos a sua senha do Google ou do Discord.</p>

        <h3>Perfil</h3>
        <p>Nome, pronomes, bio, cor ou GIF do banner, foto de perfil e idioma do app. O e-mail e o idioma só aparecem para você.</p>

        <h3>Conteúdo que você cria</h3>
        <ul>
          <li>Mensagens em canais e conversas diretas, incluindo edições, respostas e mensagens fixadas.</li>
          <li>Arquivos enviados (até 15 MB cada e 1 GB por conta), com nome, tipo e tamanho.</li>
          <li>Reações, servidores, canais, cargos, convites e amizades.</li>
          <li>Banimentos aplicados nos seus servidores, com o motivo informado.</li>
          <li>Até qual mensagem você já leu em cada canal, para mostrar o que é novo.</li>
        </ul>

        <h3>Integração com o Discord (opcional)</h3>
        <p>Se você vincular sua conta do Discord ou importar um servidor, também tratamos:</p>
        <ul>
          <li>A lista dos servidores do Discord dos quais você participa, para você escolher o que importar.</li>
          <li>Os tokens de acesso do Discord, guardados criptografados e apagados quando você desvincula a conta.</li>
          <li>A estrutura do servidor importado: nome, ícone e canais de texto e de voz.</li>
          <li>
            Uma cópia única do histórico dos canais de texto importados, com os anexos e o nome, avatar e identificador
            de quem escreveu cada mensagem, inclusive de pessoas que não têm conta no noxxie.
          </li>
          <li>Sua atividade no Discord (como &quot;Jogando X&quot;), somente se você ativar o compartilhamento de atividade.</li>
        </ul>

        <h3>Dados temporários</h3>
        <p>
          Seu status (online, ausente, não perturbe), sua atividade, o estado da sala de voz (microfone, áudio, câmera e
          tela) e os desenhos feitos sobre uma tela compartilhada ficam só na memória do servidor enquanto você está
          conectado. Eles não são gravados em banco de dados.
        </p>

        <h3>Dados técnicos</h3>
        <ul>
          <li>
            <strong>Endereço IP:</strong> usado apenas na memória do servidor, por até 60 segundos, para limitar o número
            de requisições e proteger o serviço contra abusos. Não guardamos o IP em banco de dados.
          </li>
          <li>
            <strong>Sessão:</strong> ao entrar, você recebe um token de sessão. Guardamos apenas um resumo criptográfico
            (hash) dele, válida por 30 dias e renovada enquanto você usa o app.
          </li>
          <li>
            <strong>No seu dispositivo:</strong> o app guarda localmente o token de sessão e suas preferências (tema,
            idioma, notificações, dispositivos de áudio, atalhos e outras opções).
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "nao-coletamos",
    title: "O que não coletamos",
    body: (
      <ul>
        <li>
          <strong>Não gravamos chamadas.</strong> Voz, câmera e compartilhamento de tela são transmitidos diretamente
          entre os participantes (WebRTC) e não passam por um servidor de mídia nosso.
        </li>
        <li>O app não tem telemetria, rastreamento de uso nem relatórios automáticos de erro.</li>
        <li>Não exibimos anúncios e não vendemos nem alugamos seus dados.</li>
      </ul>
    ),
  },
  {
    id: "finalidades",
    title: "Para que usamos e bases legais",
    body: (
      <ul>
        <li>
          <strong>Execução do contrato</strong> (LGPD, art. 7º, V): criar e manter sua conta, entregar mensagens e
          arquivos, montar servidores e conectar as chamadas.
        </li>
        <li>
          <strong>Consentimento</strong> (art. 7º, I): vincular o Discord, importar servidores, compartilhar sua
          atividade e mostrar no Discord que você está numa chamada do noxxie (Rich Presence). Você pode desligar cada
          um deles quando quiser.
        </li>
        <li>
          <strong>Legítimo interesse</strong> (art. 7º, IX): segurança, prevenção de abuso, limite de requisições e
          medição agregada de visitas a este site.
        </li>
        <li><strong>Cumprimento de obrigação legal</strong> (art. 7º, II): atender ordens de autoridades competentes.</li>
      </ul>
    ),
  },
  {
    id: "compartilhamento",
    title: "Com quem compartilhamos",
    body: (
      <>
        <p>Compartilhamos dados apenas com os fornecedores necessários para o serviço funcionar:</p>
        <ul>
          <li><strong>Amazon Web Services (AWS):</strong> servidores, banco de dados e armazenamento de arquivos, em São Paulo.</li>
          <li><strong>Vercel:</strong> hospeda este site e mede as visitas de forma agregada, sem cookies.</li>
          <li><strong>Google e Discord:</strong> no login e, no caso do Discord, na importação de servidores.</li>
          <li><strong>Klipy:</strong> recebe o texto das buscas de GIF e um identificador anônimo, nunca seu nome ou e-mail.</li>
          <li>
            <strong>Cloudflare e Google:</strong> servidores que ajudam a conectar as chamadas (TURN e STUN). Quando uma
            conexão direta não é possível, o áudio e o vídeo passam criptografados pelo servidor TURN.
          </li>
        </ul>
        <p>Outros pontos importantes:</p>
        <ul>
          <li>
            Como as chamadas são diretas, os outros participantes da sala podem ter acesso técnico ao seu endereço IP.
          </li>
          <li>
            Seu perfil, suas mensagens e seu status ficam visíveis para quem participa dos mesmos servidores ou
            conversas, conforme as permissões de cada servidor.
          </li>
          <li>
            Se o Rich Presence estiver ligado, o app informa ao Discord instalado no seu computador o nome do canal e do
            servidor da chamada.
          </li>
          <li>Podemos fornecer dados a autoridades quando houver obrigação legal ou ordem judicial.</li>
        </ul>
      </>
    ),
  },
  {
    id: "transferencia",
    title: "Transferência internacional",
    body: (
      <p>
        Os dados do app ficam em servidores no Brasil. Google, Discord, Klipy, Cloudflare e Vercel podem tratar dados
        fora do país, de acordo com as próprias políticas e com as garantias previstas no art. 33 da LGPD.
      </p>
    ),
  },
  {
    id: "seguranca",
    title: "Segurança",
    body: (
      <ul>
        <li>Toda a comunicação usa conexões criptografadas (HTTPS e WebRTC criptografado).</li>
        <li>Tokens de sessão são guardados apenas como hash; tokens do Discord são criptografados (AES-256-GCM).</li>
        <li>Arquivos ficam em armazenamento privado e são entregues por links temporários.</li>
        <li>Limitamos o número de requisições e conferimos as permissões de cada ação no servidor.</li>
      </ul>
    ),
  },
  {
    id: "retencao",
    title: "Por quanto tempo guardamos",
    body: (
      <ul>
        <li>Dados da conta e do perfil: enquanto a conta existir; ao excluí-la, são apagados na hora.</li>
        <li>Mensagens e arquivos: até você ou um moderador do servidor apagá-los, ou até o servidor ser excluído.</li>
        <li>Tokens do Discord: até você desvincular a conta do Discord.</li>
        <li>Dados temporários e contagens por IP: apenas enquanto você está conectado ou durante a janela de limite.</li>
      </ul>
    ),
  },
  {
    id: "direitos",
    title: "Seus direitos",
    body: (
      <>
        <p>
          Pela LGPD (art. 18), você pode pedir a confirmação de que tratamos seus dados, acesso, correção, anonimização,
          portabilidade, exclusão, informações sobre compartilhamento e a revogação do consentimento. Também pode
          reclamar à Autoridade Nacional de Proteção de Dados (ANPD).
        </p>
        <p>Muita coisa você faz direto no app:</p>
        <ul>
          <li>Editar nome, pronomes, bio, foto e banner.</li>
          <li>Apagar suas mensagens e seus arquivos.</li>
          <li>Desvincular o Discord e desligar o compartilhamento de atividade e o Rich Presence.</li>
          <li>Sair de servidores, desfazer amizades e excluir servidores que você criou.</li>
          <li>
            <strong>Baixar uma cópia dos seus dados</strong> em Configurações → Visão geral → &quot;Baixar meus
            dados&quot;: um arquivo JSON com perfil, servidores, amizades, mensagens que você escreveu, reações, arquivos
            enviados e a conta do Discord vinculada (sem os tokens).
          </li>
          <li>
            <strong>Excluir sua conta</strong> em Configurações → Visão geral → &quot;Excluir conta&quot;.
          </li>
        </ul>
        <p>
          Ao excluir a conta, apagamos na hora seus dados de perfil, sessões, a conta do Discord vinculada e os tokens
          dela, amizades, participações em servidores, conversas diretas e os arquivos que você enviou. Mensagens enviadas
          em servidores continuam visíveis para os outros membros, mas passam a aparecer como &quot;Usuário
          removido&quot;; apague antes as que não quiser manter. Servidores em que só você está são excluídos junto. Se
          você for dono de um servidor com outras pessoas, passe a posse para alguém ou exclua o servidor antes de
          excluir a conta.
        </p>
        <p>
          Se não conseguir usar o app, ou para os demais pedidos, escreva para <ContactLink /> a partir do e-mail da sua
          conta. Respondemos em até 15 dias.
        </p>
      </>
    ),
  },
  {
    id: "menores",
    title: "Crianças e adolescentes",
    body: (
      <p>
        O noxxie é destinado a pessoas com <strong>13 anos ou mais</strong>. Quem tem entre 13 e 17 anos só pode usar o
        app com autorização dos pais ou responsáveis. Se você souber de uma conta de alguém com menos de 13 anos,
        escreva para <ContactLink /> e vamos removê-la.
      </p>
    ),
  },
  {
    id: "alteracoes",
    title: "Alterações nesta política",
    body: (
      <p>
        Podemos atualizar esta política conforme o noxxie evolui. Mudanças relevantes serão avisadas nas Novidades do
        app ou neste site, e a data no topo da página sempre indica a versão atual.
      </p>
    ),
  },
  {
    id: "contato",
    title: "Contato",
    body: (
      <p>
        Dúvidas, pedidos ou reclamações sobre privacidade: <ContactLink />. Veja também os{" "}
        <Link href="/terms">Termos de Serviço</Link>.
      </p>
    ),
  },
];

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Política de Privacidade"
      updated="1 de dezembro de 2026"
      intro={
        <p>
          Esta política explica quais dados o noxxie coleta quando você usa o app e este site, para que eles são usados,
          com quem são compartilhados e como você controla tudo isso.
        </p>
      }
      sections={SECTIONS}
    />
  );
}
