import type { Metadata } from "next";
import Link from "next/link";
import { ContactLink, LegalPage, type LegalSection } from "@/components/LegalPage";

export const metadata: Metadata = {
  title: "Termos de Serviço — noxxie",
  description: "As regras para usar o noxxie: conta, conteúdo, conduta, importação do Discord e responsabilidades.",
  alternates: { canonical: "/terms" },
};

const SECTIONS: LegalSection[] = [
  {
    id: "aceitacao",
    title: "Aceitação",
    body: (
      <p>
        Estes termos valem para o aplicativo noxxie e para este site, mantidos pela equipe noxxie. Ao criar uma conta ou
        usar o noxxie, você concorda com eles e com a <Link href="/privacy">Política de Privacidade</Link>. Se não
        concordar, não use o serviço.
      </p>
    ),
  },
  {
    id: "servico",
    title: "O serviço",
    body: (
      <>
        <p>
          O noxxie permite criar servidores, conversar por texto e voz, compartilhar a tela e importar a estrutura de
          servidores do Discord. Ele está em <strong>beta</strong>:
        </p>
        <ul>
          <li>é gratuito e oferecido no estado em que se encontra;</li>
          <li>pode mudar, ficar instável, perder recursos ou passar por interrupções;</li>
          <li>pode ter bugs que afetem mensagens, arquivos ou chamadas, então guarde cópia do que for importante.</li>
        </ul>
        <p>
          O noxxie é um projeto independente e <strong>não é afiliado, patrocinado nem aprovado pelo Discord Inc.</strong>{" "}
          &quot;Discord&quot; é marca de seus respectivos donos.
        </p>
      </>
    ),
  },
  {
    id: "conta",
    title: "Sua conta",
    body: (
      <ul>
        <li>
          Você precisa ter <strong>13 anos ou mais</strong>. Entre 13 e 17 anos, só com autorização dos pais ou
          responsáveis, que também respondem pelo uso.
        </li>
        <li>O acesso é feito com uma conta Google ou Discord. Mantenha essa conta e os seus dispositivos seguros.</li>
        <li>Você é responsável pelo que acontece na sua conta. Se perceber um acesso indevido, saia das sessões e nos avise.</li>
        <li>Não crie contas para se passar por outra pessoa ou para contornar uma suspensão.</li>
      </ul>
    ),
  },
  {
    id: "conteudo",
    title: "Seu conteúdo",
    body: (
      <>
        <p>
          Mensagens, arquivos, imagens e outros conteúdos que você envia continuam sendo seus. Para o serviço funcionar,
          você nos dá uma licença gratuita, não exclusiva e limitada para armazenar, copiar, processar e exibir esse
          conteúdo às pessoas com quem você escolheu compartilhá-lo, apenas enquanto ele estiver no noxxie.
        </p>
        <p>
          Você é responsável pelo que publica e garante que tem o direito de compartilhar esse conteúdo. Quem participa
          de um servidor ou conversa pode ver, copiar ou repassar o que você envia ali.
        </p>
      </>
    ),
  },
  {
    id: "regras",
    title: "Regras de uso",
    body: (
      <>
        <p>No noxxie, é proibido:</p>
        <ul>
          <li>publicar conteúdo ilegal, incluindo qualquer forma de abuso ou exploração sexual de crianças e adolescentes;</li>
          <li>assediar, ameaçar, perseguir ou incitar ódio ou violência contra pessoas ou grupos;</li>
          <li>enviar spam, golpes, phishing, vírus ou qualquer software malicioso;</li>
          <li>violar direitos autorais, marcas ou a privacidade de outras pessoas;</li>
          <li>compartilhar a tela, gravar ou divulgar conversas de outras pessoas sem o consentimento delas;</li>
          <li>se passar por outra pessoa, pelo noxxie ou por sua equipe;</li>
          <li>
            tentar burlar limites, permissões ou a segurança do serviço, sobrecarregá-lo, ou acessá-lo por automação e
            scraping sem autorização.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: "moderacao",
    title: "Servidores e moderação",
    body: (
      <ul>
        <li>
          Donos e moderadores definem as regras dos próprios servidores e podem gerenciar cargos, apagar mensagens,
          silenciar e banir membros.
        </li>
        <li>
          A equipe noxxie pode remover conteúdo, limitar recursos ou suspender contas e servidores que violem estes
          termos ou a lei, com ou sem aviso prévio, conforme a gravidade.
        </li>
        <li>Para denunciar um conteúdo ou uma conta, escreva para <ContactLink />.</li>
      </ul>
    ),
  },
  {
    id: "discord",
    title: "Importação do Discord",
    body: (
      <ul>
        <li>Você só pode importar servidores do Discord que administra.</li>
        <li>
          A importação copia a estrutura e o histórico dos canais de texto, inclusive mensagens e nomes de outras
          pessoas. Você é responsável por ter o direito de fazer essa cópia e por avisar os membros do seu servidor.
        </li>
        <li>O uso do Discord continua sujeito aos termos e às políticas do próprio Discord.</li>
      </ul>
    ),
  },
  {
    id: "terceiros",
    title: "Serviços de terceiros",
    body: (
      <p>
        O noxxie usa serviços de terceiros, como Google e Discord para o login, Klipy para os GIFs e Cloudflare para
        conectar as chamadas. O uso desses serviços também segue os termos de cada um, e não respondemos pelo
        conteúdo ou pela disponibilidade deles.
      </p>
    ),
  },
  {
    id: "limites",
    title: "Limites de uso",
    body: (
      <p>
        Para manter o serviço estável e justo, há limites, como 15 MB por arquivo, 1 GB de arquivos por conta e um
        número máximo de ações por minuto. Esses limites podem mudar conforme o noxxie evolui.
      </p>
    ),
  },
  {
    id: "software",
    title: "Software e atualizações",
    body: (
      <ul>
        <li>O app para computador baixa e instala atualizações automaticamente para corrigir falhas e trazer novidades.</li>
        <li>
          O código do noxxie está disponível no{" "}
          <a href="https://github.com/gabrielmelogm/noxxie" target="_blank" rel="noopener noreferrer">GitHub</a>, sujeito à
          licença publicada lá.
        </li>
        <li>O nome e a marca noxxie não podem ser usados de forma que confunda as pessoas sobre a origem de um produto.</li>
      </ul>
    ),
  },
  {
    id: "responsabilidade",
    title: "Isenção e limitação de responsabilidade",
    body: (
      <>
        <p>
          Na medida permitida pela lei, o noxxie é oferecido sem garantias de funcionamento ininterrupto, livre de erros
          ou adequado a uma finalidade específica, e a equipe noxxie não responde por danos indiretos, perda de dados ou
          lucros, nem por conteúdo publicado por usuários.
        </p>
        <p>Nada nestes termos limita os direitos que você tem pelo Código de Defesa do Consumidor e pela LGPD.</p>
      </>
    ),
  },
  {
    id: "encerramento",
    title: "Encerramento",
    body: (
      <p>
        Você pode parar de usar o noxxie a qualquer momento e excluir sua conta em Configurações → Visão geral (ou pedir
        pelo e-mail <ContactLink />), como explica a <Link href="/privacy#direitos">Política de Privacidade</Link>. Também podemos encerrar contas
        que violem estes termos ou encerrar o serviço, avisando com antecedência sempre que possível.
      </p>
    ),
  },
  {
    id: "alteracoes",
    title: "Alterações nestes termos",
    body: (
      <p>
        Podemos atualizar estes termos. Mudanças relevantes serão avisadas nas Novidades do app ou neste site. Continuar
        usando o noxxie depois disso significa aceitar a nova versão.
      </p>
    ),
  },
  {
    id: "lei",
    title: "Lei aplicável",
    body: (
      <p>
        Estes termos seguem as leis do Brasil. Fica eleito o foro do domicílio do usuário para resolver qualquer
        questão relacionada a eles.
      </p>
    ),
  },
  {
    id: "contato",
    title: "Contato",
    body: <p>Dúvidas sobre estes termos: <ContactLink />.</p>,
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Termos de Serviço"
      updated="1 de dezembro de 2026"
      intro={<p>Estas são as regras para usar o noxxie. Escrevemos o texto de forma curta e direta para que você saiba exatamente o que esperar.</p>}
      sections={SECTIONS}
    />
  );
}
