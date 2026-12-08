# Запрос №4 → №1: подключение Stars local runtime к маршрутам миссии

**Владелец запроса:** исполнитель 04 (локальные Stars adapters и desktop Stars integration).
**Потребитель:** `docs/team/stars-completion-2026-12-08/deliveries/04.md`.

## Требуемое поведение

В существующих Stars routes (`apps/api/src/stars-mission-routes.ts`, владеет №1)
добавить profile-local endpoint для локального инструментального действия узла:

```
POST /api/v1/stars/missions/:id/nodes/:nodeId/local-action
Body: {
  client_request_id: string        // UUID, идемпотентность
  agent_id: string                 // реальный агент узла из миссии
  kind: "browser"|"computer"|"work"|"koscode"
  action: object                   // ComputerAction из @cosmora/contracts
  observation: {
    observation_hash: string       // 16..128 [A-Za-z0-9_-]
    observed_at: string            // ISO, не старше 120 c
    source: "desktop-bridge"|"computer-session"|"workspace"|"fixture"
    summary: string
  }
  expected_holder?: string         // stars-agent:<node>:<agent>
}
```

## Обязательные проверки сервера (не доверять телу)

1. Владелец запроса — владелец миссии; узел `nodeId` существует в текущей версии
   сохранённого плана/делегации. `agent_id` равен назначенному агенту узла.
2. `mission_digest` вычисляется **сервером** как
   `starsMissionDigest({mission_id, node_id, agent_id, goal})`, где `goal` —
   канонический текст цели узла из сохранённого плана. Клиент не может прислать
   свой digest.
3. Перед каждым нативным действием требуется актуальное наблюдение из
   компьютерного сеанса/decktop bridge; повторное нажатие с тем же
   `client_request_id` возвращает ту же квитанцию без повторного действия.
4. Результат — `StarsActionReceipt` с `mission_id/node_id/agent_id/holder/
   generation/observation_hash/action_hash/status/evidence`, без токенов,
   секретов и личных данных. `uncertain` не перезапускается вслепую.

## Совместимость

- Новый общий контракт не нужен: типы живут в `apps/api/src/stars-local-runtime.ts`
  (моя зона) и используют `ComputerAction` из `@cosmora/contracts`.
- Существующие Stars-события и WorkDAG не меняются.
- При отсутствии назначенного desktop bridge/runtime endpoint возвращает
  квитанцию `rejected` с `STARS_EXECUTOR_UNAVAILABLE`, а не фейковый `executed`.

## Проверка

`pnpm --filter @cosmora/api exec vitest run test/stars-local-runtime.test.ts` —
7/7; полный цикл с настоящим инструментом — за внешним подключением.

## Не трогаю сам

Общие Stars routes, контракты, миграции, exports, Desktop transport — владение №1/№3/№5/№7.
