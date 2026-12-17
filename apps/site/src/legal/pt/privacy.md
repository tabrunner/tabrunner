# Política de privacidade do TabRunner

_Última atualização: 2026-12-17 · Aplica-se ao TabRunner para navegadores Chromium (Chrome, Brave,
Edge, Arc, Opera, Vivaldi)._

Este documento também existe em [inglês](PRIVACY.md). Se a tradução e o texto em inglês divergirem,
vale o texto em inglês.

**Em resumo:** o TabRunner é um agente de navegador que você mesmo roda. Não existe servidor do
TabRunner, nem conta, nem telemetria, nem analytics. Tudo o que você digita ou configura fica no seu
dispositivo, no armazenamento local do navegador. Os seus dados só vão para (1) o provedor de IA que
**você** configurou, (2) os sites em que você pede para o TabRunner agir e, só se você usar esses
recursos, (3) uma ponte MCP local na sua própria máquina, (4) o endereço de onde você importar uma
habilidade, (5) o serviço do Jev que você escolher, (6) os servidores MCP remotos que você
adicionar, (7) os endereços dos seus webhooks e (8) o GitHub, quando você relatar um problema.

---

## 1. O que o TabRunner coleta

**Nós não coletamos nada.** O TabRunner não tem backend, sistema de contas nem telemetria. Ele não
se comunica com os desenvolvedores, com servidores de licença nem com nenhum serviço de analytics em
momento algum, inclusive enquanto está em execução. A extensão funciona inteiramente entre o seu
navegador, o provedor que você configurou e os sites em que você a coloca para trabalhar.

**O que você fornece.** O TabRunner guarda no armazenamento local do navegador
(`chrome.storage.local`, no namespace `local:tabrunner:*`):

- **Configuração dos provedores**: os provedores que você adiciona (nome, URL base, formato da API
  e, se quiser, o modelo preferido) e a **chave de API** que você cola ou o **token de login** de
  uma assinatura. As chaves e os tokens ficam guardados localmente para que você só precise
  informá-los uma vez.
- **Histórico de conversas**: o texto da tarefa, as respostas do provedor, os planos e as ações do
  TabRunner. O plano pode incluir o site, os nomes dos botões e as etapas que você deixou para
  confirmar depois ou recusou. O TabRunner mantém as 50 conversas mais recentes.
- **Documentos de memória**: os arquivos opcionais `AGENTS.md` (as suas instruções permanentes) e
  `MEMORY.md` (o que o TabRunner aprendeu), exibidos no painel Configurações → Memória.
- **Habilidades**: as receitas opcionais exibidas em Configurações → Habilidades (nome, descrição,
  sites, instruções), sejam elas escritas à mão, geradas a partir de uma conversa ou importadas.
- **Conexões**: a chave do Jev e, de cada servidor MCP remoto e cada webhook que você adicionar, o
  endereço e os cabeçalhos de autenticação que você salvar.
- **Preferências**: o tema, o idioma e a escolha de revisar ou não todos os planos no painel lateral.

## 2. O que o TabRunner processa e para onde isso vai

Quando uma tarefa é executada, o TabRunner lê a página em que você está trabalhando e a transforma
num **snapshot compacto da árvore de acessibilidade** (`[ref=e12] button "Submit"`), sem o HTML
bruto, os scripts ou as mídias da página. Esse snapshot, o texto da sua tarefa, a conversa até o
momento e, quando houver, a captura de tela da página são enviados **ao provedor que você
configurou**, com a sua própria chave de API ou o seu login por assinatura, via HTTPS. As respostas
do provedor e as chamadas de ferramenta que ele faz voltam para a extensão, que as executa no seu
navegador como entrada real de usuário. Quando a árvore e a digitação não bastam, uma chamada de
ferramenta também pode **executar um script curto dentro da página** (para definir o valor de um
campo teimoso ou ler algo que a árvore omite) e ler a **atividade de rede e do console** da aba
(endereços e status, nunca o conteúdo das respostas). Os resultados dos scripts têm tamanho limitado
e, antes de entrarem na conversa, perdem tudo o que pareça uma credencial. Como qualquer outra ação,
os scripts só rodam dentro de uma tarefa que você iniciou.

**Antes de você revisar o plano**, o TabRunner envia a tarefa e o primeiro snapshot da página ao
seu provedor para que ele prepare o plano. O provedor também recebe os ajustes que você pedir,
quais etapas quer confirmar na hora e se você recusou alguma ação.

**O TabRunner nunca envia os seus dados para nenhum outro lugar.** Esta é a lista completa dos
destinatários na rede:

1. **O provedor que você configurou**: o provedor de modelos (ou endpoint personalizado) que você
   escolheu. Ele recebe a tarefa, os snapshots das páginas, as capturas de tela e a sua chave de API
   ou o token do seu login, para autenticação. A chave ou o token é transmitido somente para esse
   provedor, via TLS, como parte da própria API dele.
2. **Os sites que você pede para ele controlar**: navegar, clicar e digitar num site gera o mesmo
   tráfego que a sua própria sessão do navegador geraria, com os logins que você já tem. O TabRunner
   não redireciona, não registra e não captura esse tráfego além do que o próprio site já vê.
3. **Uma ponte MCP local na sua própria máquina, se você rodar uma**: um cliente de IA que você
   mesmo roda (Claude Code, Claude Desktop) pode controlar o TabRunner por meio de um daemon que
   escuta em `127.0.0.1`. Nada fora da sua máquina consegue acessá-lo, e o daemon não armazena nada:
   ele repassa as tarefas que chegam e o andamento das execuções que sai. Ele só existe enquanto
   você o mantém rodando; sem ele, o TabRunner não se conecta a nada. Veja
   [docs/mcp.md](docs/mcp.md).
4. **O endereço de uma habilidade, só quando você importa uma**: Configurações → Habilidades →
   Importar busca o endereço https que você digitou, no momento em que você pede; nada seu vai
   junto além da própria requisição. Se você informar um repositório do GitHub em vez de um
   arquivo, o TabRunner primeiro pede à API pública do GitHub a lista de arquivos desse
   repositório e depois baixa todas as habilidades que encontrar nela (até 25), para você escolher
   quais salvar. O TabRunner nunca busca nem atualiza habilidades por conta própria.
5. **O Jev, só se você cadastrar uma chave dele**: Configurações → Provedores → Jev. O Jev é um
   modelo barato para o qual o seu modelo pode passar trechos rotineiros de cliques e digitação. A
   cada passo desse trecho, o serviço que você escolheu (TypeSafe, OpenRouter, Cloudflare Workers
   AI ou Vercel AI Gateway) recebe a sua chave do Jev, o endereço e o título da página, uma lista
   dos controles dela (o tipo de cada um, o rótulo, o valor atual e o texto ao redor), até 3 mil
   caracteres do texto que aparece na tela, o objetivo que o seu modelo escreveu, os valores que o
   Jev pode digitar e os últimos passos dele. Campos de senha e de cartão nunca entram nessa lista.
   A TypeSafe, que faz o Jev, não treina modelos com esses dados e só os guarda pelo tempo
   necessário; o OpenRouter e a Vercel repassam tudo para a TypeSafe; a Cloudflare roda o próprio
   Jev e não guarda nada. Sem chave, ou com o Jev desligado, nada vai para nenhum deles.
6. **Servidores MCP remotos, só se você adicionar um**: Configurações → MCP → Conectar a
   servidores MCP. Quando uma tarefa começa, e quando você clica em Testar conexão, o TabRunner se
   conecta a cada servidor ativado para listar as ferramentas dele, enviando os cabeçalhos de
   autenticação que você salvou. Nas tarefas do painel lateral e nas agendadas, o TabRunner pede
   permissão antes de cada uso de uma ferramenta remota, mesmo que você já tenha aprovado o plano. A
   cada chamada, o servidor recebe os dados que o modelo preparou, que podem incluir trechos da
   página ou da conversa. Se o servidor fizer uma pergunta durante a tarefa, a sua resposta vai para
   ele. O que o servidor faz com esses dados depende de quem o mantém. Sem servidores, ou com todos
   desativados, o TabRunner não se conecta a nenhum.
7. **Os seus webhooks, só se você adicionar um**: Configurações → Comportamento → Webhooks. Quando
   acontece o evento que você escolheu (uma tarefa começa, termina, espera uma resposta sua ou dá
   erro), o TabRunner faz um POST para o endereço que você informou, com os cabeçalhos que você
   salvou. Ele leva o evento, o horário, o id da conversa e o texto da tarefa e, conforme o evento,
   o resumo e como a tarefa terminou, a pergunta e as opções dela, ou a mensagem de erro. Cada
   texto é cortado em 2 mil caracteres. O envio acontece uma vez só, sem novas tentativas. Sem
   webhooks, nada é enviado.
8. **O GitHub, só quando você relatar um problema**: "Relatar um problema", ou "Reportar no GitHub"
   abaixo de um erro, mostra o texto antes: um título e os detalhes, com a versão e o idioma do
   TabRunner, o user-agent do seu navegador, o nome, o formato da API e o modelo do provedor, o host
   do endereço dele e o erro, se houver. Fora o erro, o TabRunner não inclui nada da conversa nem da
   página, e nunca a sua chave de API. No erro, ele troca por `[hidden]` o que parece chave, e-mail
   ou o caminho de um arquivo seu, mas algo pode escapar, então leia o texto antes. Você pode editar
   o texto ou deixar os detalhes de fora. Quando você clica em "Abrir o GitHub", o texto vai para o
   GitHub dentro do endereço da página de nova issue: o GitHub recebe o texto e o histórico do
   navegador guarda esse endereço, mesmo que você nunca envie a issue. O texto só vira uma issue
   pública se você enviar por lá.

Mais ninguém (nenhum servidor intermediário, nenhum proxy, nenhum serviço de analytics, nenhum
servidor dos desenvolvedores) recebe os seus dados, em momento algum.

**O site tabrunner.app é separado da extensão.** Nas páginas em português, o link "Ajuda" usa o
featury, o serviço que mostra a nossa central de ajuda. Essas páginas carregam o script do featury
ao abrir, e ele recebe o que você busca ou comenta na ajuda. A extensão não usa o featury.

## 3. O que continua privado

- **Campos sensíveis nunca saem da página.** Campos de senha, de número de cartão e outros campos
  `password` ou sensíveis ficam de fora da árvore de acessibilidade, então não são enviados ao
  modelo. E, antes que qualquer resultado de script entre na conversa, os valores que parecem
  credenciais (tokens, chaves de API, cookies) são removidos.
- **As capturas de tela feitas para o modelo são temporárias.** Uma captura de tela feita para o
  contexto do modelo é comprimida (JPEG q80) e removida antes de a transcrição ser salva no
  armazenamento. As imagens que você mesmo anexa, quando o modelo aceita imagens, são guardadas como
  parte dessa transcrição.
- **As gravações dos guias passo a passo ficam no dispositivo.** Se você pedir que uma tarefa seja
  documentada, as capturas de tela de cada etapa ficam guardadas no banco de dados local deste
  navegador. Elas nunca entram no que é enviado ao modelo, então uma gravação não tem como chegar ao
  seu provedor. Elas são excluídas junto com a conversa a que pertencem, e o recurso inteiro pode
  ser desativado em Configurações → Guias passo a passo.
- **Armazenamento só local.** Todas as configurações e todo o histórico ficam no armazenamento local
  do navegador, neste dispositivo. Desinstalar a extensão apaga tudo isso.

## 4. O que você controla

- **Excluir uma conversa**: Histórico → ⋯ → Excluir. Remove essa transcrição deste dispositivo.
- **Limpar a memória**: Configurações → Memória. Exclua qualquer fato lembrado na própria linha
  dele, ou desative "Lembrar o que aprende" para que novos fatos deixem de ser salvos. Isso impede
  que esse conteúdo seja enviado com as próximas tarefas.
- **Remover um provedor**: Configurações → Provedores → Remover. Apaga a chave de API ou o token de
  login guardado; você pode adicionar de novo quando quiser.
- **Remover a chave do Jev**: Configurações → Provedores → Jev → Remover chave. O interruptor dessa
  seção, ou o do menu de ajustes do painel, desliga o Jev e mantém a chave.
- **Excluir uma habilidade**: Configurações → Habilidades. O interruptor pausa uma habilidade sem
  excluí-la; ao excluir, ela sai de todas as próximas tarefas.
- **Remover um servidor MCP ou um webhook**: Configurações → MCP, ou Configurações → Comportamento
  → Webhooks. O interruptor desliga o item sem apagá-lo; Remover apaga o item junto com os
  cabeçalhos salvos.
- **Parar quando quiser**: aperte Esc ou o botão Parar no painel, use o botão de parar na lista da
  faixa Tarefas ou feche a aba que a tarefa está controlando. Qualquer uma dessas opções interrompe
  a tarefa. Fechar o painel NÃO interrompe a tarefa: ela assume a aba em que você está (ou abre uma
  própria, quando não há página para trabalhar) e continua trabalhando depois que o painel fecha. A
  ideia é justamente essa: você manda a tarefa e pode esquecê-la. Nada é enviado depois que a tarefa
  é interrompida.
- **Desinstalar**: remover a extensão em `chrome://extensions` apaga todo o armazenamento local
  dela.

## 5. Para que serve cada permissão

| Permissão                             | Para que serve                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `debugger`                            | Entrada real e confiável: cliques e teclas são enviados pelo Chrome DevTools Protocol, para que os sites não possam ignorá-los. É também o canal da ferramenta de script na página e do registro de rede e console, sempre dentro de uma tarefa que você iniciou.                                                                                                                                                                                                                                     |
| `scripting`                           | Injeta, na aba que o TabRunner lê, o script que gera o snapshot da árvore de acessibilidade e também o script que define o valor de um campo quando a digitação não funciona.                                                                                                                                                                                                                                                                                                                         |
| `sidePanel`                           | Exibe a interface de conversa em que você escreve as tarefas e acompanha a execução.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `tabs`                                | Assume a aba em que você está ou abre uma aba própria para a tarefa, lê a URL e o título, e troca de aba quando uma tarefa faz referência a outra aba aberta.                                                                                                                                                                                                                                                                                                                                         |
| `activeTab`                           | Dá acesso à aba de onde você envia uma tarefa, a cada ação.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `tabGroups`                           | Agrupa a aba de cada tarefa e dá ao grupo o nome da tarefa (✓/✗/? quando ela termina, e depois recolhe o grupo).                                                                                                                                                                                                                                                                                                                                                                                      |
| `storage`                             | Guarda localmente as configurações dos provedores, o histórico e a memória.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `unlimitedStorage`                    | Evita que o navegador descarte as gravações dos guias passo a passo. Uma tarefa documentada salva uma captura de tela de cada etapa no banco de dados local deste navegador, e uma única gravação pode chegar a dezenas de megabytes. As imagens ficam no dispositivo e nunca são enviadas ao modelo.                                                                                                                                                                                                 |
| `notifications`                       | Avisa quando uma tarefa em segundo plano termina, dá erro ou pausa para perguntar algo a você enquanto o painel está fechado.                                                                                                                                                                                                                                                                                                                                                                         |
| `alarms`                              | Inicia as tarefas que você agendou, reconecta a ponte MCP local e mantém as tarefas longas em execução com o painel fechado.                                                                                                                                                                                                                                                                                                                  |
| `declarativeNetRequestWithHostAccess` | Remove o cabeçalho `Origin` das chamadas que o próprio TabRunner faz ao provedor que você configurou. Um login por assinatura (em vez de uma chave de API colada) é recusado quando a requisição chega com uma origem de navegador. A regra vale para uma lista fixa de hosts de API de provedores e só altera cabeçalhos de requisição nesses hosts, nunca nas páginas que você visita nem no site que está sendo automatizado. Ela não bloqueia nada, não redireciona nada e não lê nenhuma página. |
| Permissões de host (`<all_urls>`)     | O TabRunner precisa conseguir navegar, ler e interagir com qualquer site que você pedir para ele usar. Ele só usa essa permissão enquanto há uma tarefa em execução.                                                                                                                                                                                                                                                                                                                                  |

## 6. Travas de segurança

- **Painel lateral.** Por padrão, o plano começa na hora. Se o TabRunner prevê uma ação como
  enviar uma mensagem, pagar uma conta ou excluir um arquivo, ele espera você revisar o plano
  inteiro antes de começar. Para revisar todos os planos, vá a Configurações → Comportamento e
  desative a opção de começar sem revisão.
- **Sua aprovação.** Todas as etapas vêm marcadas. Ao aprovar o plano, você autoriza as etapas
  marcadas só para essa tarefa. Desmarque uma etapa para o TabRunner pedir sua confirmação
  quando chegar a ela. Confira o site e o nome do botão antes de aprovar um clique. Se a ação
  corresponder ao que você aprovou, o TabRunner pode clicar uma vez sem perguntar de novo.
  Ele pede confirmação se notar um destinatário diferente, um pagamento imprevisto ou outra
  mudança desse tipo. Também pergunta se não conseguir verificar se a ação é a mesma.
  A IA pode se enganar sobre o que um botão faz.
- **Tarefas agendadas.** O painel pede uma confirmação à parte antes de criar um agendamento.
  As tarefas agendadas rodam sem nova revisão do plano. Antes de pagar, enviar, apagar ou
  finalizar algo em seu nome, ou de usar uma ferramenta MCP remota, a tarefa para e espera o
  seu OK.
- **Clientes MCP.** As tarefas que você delega por um cliente começam sem a revisão do plano
  no painel. O cliente deve mostrar as perguntas do TabRunner e repassar suas respostas. Se ele
  controlar o navegador diretamente, não usa o modelo nem as confirmações do TabRunner. Nesse
  caso, o próprio cliente deve pedir sua autorização. O TabRunner identifica a aba controlada e
  registra as ações no histórico da conversa com o nome do cliente.
- **Nenhuma vigilância em segundo plano.** O TabRunner só lê as páginas e age nelas enquanto uma
  tarefa iniciada por você está em execução, e só nas abas que essa tarefa usa.

## 7. Alterações nesta política

Se o tratamento de dados do TabRunner mudar de um jeito que afete esta política, este documento será
atualizado e a mudança de versão será registrada no changelog correspondente. Mudanças relevantes
serão destacadas nas notas da versão da extensão.

## 8. Empresa e contato

O TabRunner é publicado pela **OPENWINGS AUTOMACAO COMERCIAL LTDA.** (Openwings), inscrita no
CNPJ **63.852.648/0001-06**.

Sede: Rua Padre João Wislinski, 441, Santa Cândida, Curitiba, PR, CEP 82630-494, Brasil.

Dúvidas sobre esta política? Envie um e-mail para
[contato@openwings.com.br](mailto:contato@openwings.com.br).
