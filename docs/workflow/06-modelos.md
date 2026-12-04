# 06. Modelos

> **Status: decidido** na [spec 0002](../specs/0002-model-routing.md) (feature 6 do [scope](../scope/scope.md)). A spec é o contrato; esta página explica para humanos.

## Provedores em uso (levantado em 20/11/2026)

| Provedor (T3) | Conta | Modelos usados |
|---|---|---|
| Claude (`claudeAgent`) | Claude Pro | Opus 5.5, Sonnet 5.5, Haiku 5.5 |
| Antigravity (`antigravity`) | Gemini | Gemini 4 Hydrogen (o único desde 04/12/2026) |

**GitHub Copilot foi descartado** (20/11/2026): a cota mensal acabou no meio do trabalho, e dois provedores são mais simples de controlar. Rode `orchestrator_capabilities` para ver o catálogo atual; se um modelo da tabela sumir, emende a spec 0002, não improvise.

## Princípios

1. **Claude Pro escreve.** Specs, código, testes: tudo sai de um modelo Claude. Opus para julgamento (`/scope`, `/architect`, `/debug`), Sonnet para construir (`/develop`, `/test`, `/check verify`, `/audit`, `/sync`).
2. **Antigravity revisa e redige.** Crítica de spec, `/check review` e `/document` no Gemini 4 Hydrogen. Como quem escreve é Claude, a revisão é independente por construção.
3. **Reserva no Antigravity, com review invertido.** Se a cota do Pro acabar, a autoria cai para o Gemini 4 Hydrogen. Aí o review desse trabalho roda num Claude (Opus 5.5), para continuar sendo de outra família; sem cota, ele espera.

## Tabela

| Skill | Onde roda | Reserva |
|---|---|---|
| `/scope`, `/architect`, `/debug` | Claude Pro · Opus 5.5 | Antigravity · Gemini 4 Hydrogen (review invertido) |
| `/develop`, `/test`, `/check verify` | Claude Pro · Sonnet 5.5 | Antigravity · Gemini 4 Hydrogen (review invertido) |
| `/develop` escalado | Claude Pro · Opus 5.5 | Antigravity · Gemini 4 Hydrogen (review invertido) |
| `/audit`, `/sync` | Claude Pro · Sonnet 5.5 | Antigravity · Gemini 4 Hydrogen |
| crítica do `/architect`, `/check review` | Antigravity · Gemini 4 Hydrogen | outro Claude (avisando que não foi independente) |
| `/document` | Antigravity · Gemini 4 Hydrogen | Claude Pro · Haiku 5.5 |
| `scout`, `researcher` | Haiku (frontmatter do agente) | modelo da sessão fora do Claude Code |

**Quando o `/develop` sobe para Opus:** a spec é crítica (auth/permissões, integridade de dados, pagamentos, migração; na dúvida pergunta uma vez) ou houve dois relatórios seguidos de `/check verify` com falha em `docs/reviews/` na mesma feature.

## Como é aplicado

- A GAIA lê a tabela quando lança ou delega uma thread no T3. O resumo e o link da spec estão em `global/RULES.md`, que todo provedor carrega.
- Reserva sem perguntar: se o provedor está desligado ou a execução falha por cota, limite ou indisponibilidade, a GAIA passa para a próxima opção e diz qual usou.
- Modelo errado: a skill avisa uma vez por thread (só se souber o modelo por fonte confiável) e oferece relançar. Não bloqueia.
- Nenhum `SKILL.md` tem `model:`; esse campo só funciona no Claude Code.

## Evidência e próximo passo

GPT‑6.2 Sol fez cinco cross checks com achados reais antes do Copilot sair. O cross check desta própria spec rodou no Gemini 3.8 Flash e trouxe 13 achados, 9 aplicados: primeira evidência a favor do Gemini como revisor. Em 04/12/2026 o Antigravity ficou só com o Gemini 4 Hydrogen; o primeiro review nele (spec 0005, rodada 1) achou três problemas maiores reais. A comparação com o GPT‑OSS não é mais possível.
