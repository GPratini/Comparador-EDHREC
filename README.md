# DeckScope

Aplicação web simples para comparar cartas de Commander com os dados públicos do EDHREC.

## Publicação no GitHub Pages

Este repositório inclui um workflow de implantação em `.github/workflows/pages.yml`.

As páginas estáticas podem ser publicadas diretamente pelo GitHub Actions, mas o formulário também depende do encaminhamento da API EDHREC. Em produção no GitHub Pages, o navegador tenta consultar `json.edhrec.com`; a disponibilidade pode depender das regras CORS desse serviço. Para funcionar sem essa limitação, hospede `server.mjs` em um provedor Node.js e aponte o cliente para uma API intermediária compatível.

## Requisitos

- Node.js 20 ou mais recente.
- Acesso à internet para consultar `json.edhrec.com` e as sugestões de comandantes do Scryfall.

## Executar

```powershell
node server.mjs
```

Abra `http://localhost:3000`. Para escolher outra porta, defina `PORT` antes de iniciar o servidor.

## Usar

Digite pelo menos três letras no campo de comandante e escolha uma das sugestões. A identidade de cores correspondente será selecionada automaticamente; um nome digitado exatamente também atualiza as cores quando encontrado. A combinação continua editável. Informe também a porcentagem de corte entre 0 e 100 antes de analisar. Cartas cuja inclusão ultrapasse esse valor em qualquer métrica ficam com a linha avermelhada e a métrica correspondente em vermelho. Depois, cole até 100 cartas, uma por linha. As sugestões usam a busca de comandantes do Scryfall; linhas com quantidade no início (por exemplo, `1 Sol Ring` ou `1x Sol Ring`) também são aceitas. Plains, Island, Swamp, Mountain e Forest são ignorados tanto no contador quanto nas consultas.

Os resultados mostram:

- **No comandante:** `num_decks` retornado pelo EDHREC para a carta e inclusão calculada como `num_decks / potential_decks`, quando ela aparece nas listas de recomendações daquele comandante. Segundo o [FAQ do EDHREC](https://edhrec.com/faq), decks potenciais são os que poderiam incluir a carta, considerando comandante, identidade de cor, data de lançamento e filtros ativos; passe o cursor sobre a porcentagem para ver a explicação.
- **Na combinação:** quantidade de decks que incluem a carta na identidade selecionada e sua porcentagem sobre o total de decks daquela combinação, conforme o contador da página EDHREC. A contagem da carta vem da página de combinação ou, como fallback, da página individual da carta.
- **Popularidade geral:** decks e inclusão global retornados pela página da carta no EDHREC.

A tabela começa ordenada por **Popularidade geral**, da maior para a menor quantidade de decks. Os cabeçalhos das outras colunas métricas podem ser clicados para ordenar; clique novamente para inverter a direção. Cartas sem valor para a coluna selecionada ficam no final.

O servidor local encaminha as consultas para `json.edhrec.com`, pois a API não permite chamadas diretas do navegador com CORS. Os dados são fornecidos pelo EDHREC e podem mudar.

Se uma carta não aparecer nas listas retornadas para o comandante, a tabela mostra **Não listado** — isso não significa que ela esteja em zero decks. O total geral de decks do comandante e o `potential_decks` de uma carta são bases diferentes, portanto não devem ser comparados como se fossem o mesmo denominador.
