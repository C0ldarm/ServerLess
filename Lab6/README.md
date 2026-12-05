# Лабораторна робота 6. SQS, мертва черга, часткові збої пакета (варіант 1: дві черги за пріоритетом)

Продовження лабораторної 5 (організації, користувачі, HTTP API, авторизатор) окремим стеком `lab6-api-dev`.
Додано асинхронну обробку завдань: HTTP-продюсер ставить завдання в одну з двох черг SQS за полем `priority`,
споживач Lambda обробляє їх пакетами, повертає лише невдалі повідомлення (`batchItemFailures`), а отруйні
повідомлення після трьох спроб переїжджають у мертву чергу.

## Вміст репозиторію

| Шлях | Призначення |
|---|---|
| `serverless.yml` | усе з лаби 5 + черги, DLQ, прив'язки споживача, алярми, продюсер |
| `src/tasks.js` | `POST /organizations/{orgId}/tasks` — продюсер, відповідає 202, обирає чергу за `priority` |
| `src/worker.js` | споживач: пакет, часткові збої, ідемпотентний запис `TASK#<taskId>` |
| `src/organizations.js`, `src/users.js`, `src/authorizer.js`, `src/lib/*` | код лаби 5 без змін |
| `test/unit.*.test.js` | 27 модульних тестів (21 з лаби 5 + 6 на продюсер і споживача) |
| `test/integration.test.js` | 5 інтеграційних тестів проти розгорнутого стека |

## Ресурси

| Ресурс | Ім'я | Параметри |
|---|---|---|
| Черга завдань | `lab6-api-dev-tasks` | VisibilityTimeout 60 с, long polling 20 с, redrive у DLQ після 3 отримань |
| Черга термінових завдань (варіант 1) | `lab6-api-dev-tasks-high` | ті самі параметри, redrive у ту саму DLQ |
| Мертва черга | `lab6-api-dev-tasks-dlq` | зберігання 14 діб |
| Продюсер | `lab6-api-dev-enqueueTask` | HTTP API, авторизатор, `sqs:SendMessage` на обидві черги |
| Споживач | `lab6-api-dev-worker` | таймаут 10 с; дві прив'язки SQS: `tasks` (batch 10, вікно 5 с), `tasks-high` (batch 10, вікно 0 с); обидві `ReportBatchItemFailures`, `maximumConcurrency: 2` |
| Алярм | `lab6-api-dev-queue-stalled` | `ApproximateAgeOfOldestMessage` черги `tasks`, Maximum, 60 с × 3, > 300 с |
| Алярм | `lab6-api-dev-high-queue-stalled` | `ApproximateAgeOfOldestMessage` черги `tasks-high`, Maximum, 60 с × 1, > 60 с |
| Алярм | `lab6-api-dev-dlq-not-empty` | `ApproximateNumberOfMessagesVisible` DLQ, Maximum, 300 с, > 0 |
| Таблиця | `lab6-api-dev` | як у лабі 5: provisioned 5/5, LSI `ByCreated`; завдання — елементи `ORG#<orgId>` / `TASK#<taskId>` |

**Обмеження конкурентності.** Методичка пропонує `reservedConcurrency: 2`. У цьому акаунті загальний ліміт
одночасних виконань Lambda — 10, а AWS вимагає лишати незарезервованими щонайменше 10, тож будь-яке резервування
відхиляється (`InvalidParameterValueException: ... decreases account's UnreservedConcurrentExecution below its
minimum value of [10]`). Тому споживача обмежено параметром прив'язки `maximumConcurrency: 2` (ScalingConfig
event source mapping): Lambda не запускає більше двох одночасних обробників на кожну чергу, і на відміну від
резервування це не спричиняє тротлінгу з поверненням повідомлень у чергу.

## Продюсер

```
POST /organizations/{orgId}/tasks
{ "taskId": "t1", "title": "звіт", "priority": "high" | "normal", "workMs": 0..1000 }
-> 202 { "accepted": true, "priority": "high", "messageId": "..." }
```

`priority` необов'язкове (типово `normal`); `high` → черга `tasks-high`, інакше → `tasks`. `workMs` — необов'язкова
імітація тривалості обробки (для вимірювання затримки у варіанті 1). 202 означає «прийнято до виконання»: завдання
вже в черзі, але ще не оброблене.

## Споживач

Три сценарії для кожного повідомлення: успіх (запис `TASK#<taskId>` з умовою `attribute_not_exists(SK)`);
дубль (`ConditionalCheckFailedException` — повідомлення вже оброблене, видаляється з черги як успішне);
справжня помилка (`messageId` потрапляє в `batchItemFailures` і повертається в чергу окремо від решти пакета).
Розбір тіла повідомлення виконується до запису, тому зламане повідомлення не залишає маркера і йде на повтор.

Керовані сценарії для експериментів: `title` містить `fail` — синтетичний збій; `title` починається з `slow` —
затримка 8 с.

## VisibilityTimeout

```
VisibilityTimeout = таймаут функції × 6, але не менше ніж таймаут функції + вікно накопичення пакета
                  = max(10 × 6, 10 + 5) = 60 с
```

## Запуск

Потрібні Node.js 22.13+ (або 20.19+, 24+), профіль AWS CLI, регіон `us-east-1`, файл `.env` з `API_TOKEN`
(і `API_URL` для інтеграційних тестів).

```bash
npm install
npm run deploy           # osls deploy
npm test                 # 32 тести: 27 модульних + 5 інтеграційних
npm run test:unit        # лише модульні
npm run remove           # osls remove
```

```bash
curl -s -X POST "$API_URL/organizations/demo/tasks" \
  -H "Authorization: Bearer $API_TOKEN" -H "content-type: application/json" \
  -d '{"taskId":"t1","title":"звіт","priority":"high"}'
```

## Вартість

Безкоштовний рівень SQS — 1 млн запитів на місяць безстроково. Життєвий цикл повідомлення — щонайменше три запити
(SendMessage, ReceiveMessage, DeleteMessage; ReceiveMessage і DeleteMessage Lambda виконує пакетами до 10).
Основну частину запитів дає не трафік, а постійне довге опитування: кожна прив'язка тримає кілька опитувачів, які
роблять ReceiveMessage навіть у порожню чергу. Дві черги — удвічі більше холостих запитів, тому стек не можна
лишати розгорнутим.

| Складова (1 млн завдань, без безкоштовного рівня) | Розрахунок | Вартість |
|---|---|---|
| API Gateway HTTP API | 1 000 000 × $1,00 / 1 000 000 | $1,00 |
| Lambda: виклики продюсера й авторизатора | 2 000 000 × $0,20 / 1 000 000 | $0,40 |
| Lambda: виклики споживача (пакети по 10) | 100 000 × $0,20 / 1 000 000 | $0,02 |
| SQS: Send + Receive + Delete | ≈ 1 000 000 + 100 000 + 100 000 = 1,2 млн × $0,40 / 1 000 000 | ≈ $0,48 |
| DynamoDB provisioned 5/5 | $0,00065 × 5 × 730 + $0,00013 × 5 × 730 | $2,85 за місяць |

Для самої лабораторної (кілька сотень повідомлень) усе, крім HTTP API (частки цента), входить у безкоштовний рівень.

## Прибирання

```bash
npm run remove
```

Після цього перевірити, що не лишилося черг, алярмів і груп журналів `lab6-api` (`aws sqs list-queues`,
`aws cloudwatch describe-alarms --alarm-name-prefix lab6-api`,
`aws logs describe-log-groups --log-group-name-prefix /aws/lambda/lab6-api`), і видалити ті, що лишились.
