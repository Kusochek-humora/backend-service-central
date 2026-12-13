# API шоу «На слабо»

«На слабо» работает на том же бэке и том же Quiz API, что и «Тіл ұшында» / «Своя игра». Здесь описано только то, что отличается. Всё общее (авторизация, роли, медиа, игроки и фото, механики вопросов, очки, WebSocket, формат ошибок) — в [QUIZ_API.md](QUIZ_API.md).

| | |
|---|---|
| REST | `https://backend.test-standup.ru/api/...` |
| WebSocket | `wss://backend.test-standup.ru/ws/sessions/:id?role=screen&token=…` / `?role=host&token=<jwt>` |
| OpenAPI | `https://backend.test-standup.ru/docs/json`, UI: `/docs` (раздел «Quiz: На слабо») |
| Вход | те же пользователи, что и у «Тіко» |

Изменения только добавляют новое: фронт «Тіко» переделывать не нужно.

---

## 1. Игры двух шоу

| Запрос | |
|---|---|
| `POST /api/games { title, description?, kind: "na_slabo" }` | `kind`: `standard` (по умолчанию) или `na_slabo` |
| `GET /api/games?kind=na_slabo` | только игры «На слабо»; без параметра — все. У каждой в списке есть `kind` |
| `PATCH /api/games/:id` | `kind` не меняется |
| `POST /api/games/:id/duplicate` | копирует и наказания |

**Админке «На слабо» всегда передавайте `kind`**: иначе в списке появятся игры «Тіко». Админке «Тіко» стоит добавить `?kind=standard`, чтобы не видеть игры «На слабо».

`GET /api/games/:id` дополнительно возвращает (у обычных игр — пустые массивы):

```json
{
  "kind": "na_slabo",
  "rounds": [],
  "punishmentCategories": [
    { "id": "…", "order": 0, "title": "Пельмени судьбы",
      "punishments": [ { "id": "…", "order": 0, "price": 100, "title": "…", "description": "…", "mediaId": null } ] }
  ],
  "superPunishments": [ { "id": "…", "order": 0, "title": "…", "description": "…", "mediaId": null, "price": null } ]
}
```

---

## 2. Наказания: редактирование (admin)

| Метод | Путь | Тело |
|---|---|---|
| POST | `/api/games/:id/punishment-categories` | `{ title }` |
| PATCH, DELETE | `/api/punishment-categories/:id` | `{ title }` |
| PUT | `/api/games/:id/punishment-categories/order` | `{ ids }` |
| POST | `/api/punishment-categories/:id/punishments` | `{ price, title, description?, mediaId? }` |
| PATCH, DELETE | `/api/punishments/:id` | любые из этих полей |
| PUT | `/api/punishment-categories/:id/punishments/order` | `{ ids }` |
| POST | `/api/games/:id/super-punishments` | `{ title, description?, mediaId?, price? }` |
| PATCH, DELETE | `/api/super-punishments/:id` | любые из этих полей |
| PUT | `/api/games/:id/super-punishments/order` | `{ ids }` |

- Категорий в игре до **6**, наказаний в категории до **10**, `price` — целое > 0.
- `mediaId` — любой тип из `POST /api/media` (картинка, аудио, видео). Пока файл стоит в наказании, удалить его нельзя (`409 MEDIA_IN_USE`).
- `price` у супернаказания: `null` — очки за него не начисляются.
- Пока игра идёт, править нельзя (`409 GAME_IN_USE`).

---

## 3. Супераунд

`POST /api/games/:id/rounds { "title": "Супервопрос", "type": "super" }`, затем одна тема и один вопрос.

Ограничения (нарушение → `422 VALIDATION_ERROR`):
- раунд `super` в игре **один**, в нём **одна тема** и **один вопрос**;
- вопрос — `kind: "options"`, **ровно 4 варианта, ровно один верный**.

`price` у вопроса обязателен, как у любого. Ставок и финалистов нет: вопрос открывается сразу в фазе `play`.

---

## 4. Ход игры

```
board → question_shown → (timer_running) → answer_revealed → board          ответил: POST /scores
                 └──── не ответил: open_punishments ──→ punishment_board
                                        open_punishment ──→ punishment_shown ──→ show_board → board

раунд super, не ответил: open_super_punishment ──→ punishment_shown ──→ show_board
```

Новые статусы: `punishment_board` (поле наказаний) и `punishment_shown` (карточка).

### Новые команды (`POST /api/sessions/:id/commands`)

| type | payload | Откуда → куда | |
|---|---|---|---|
| `open_punishments` | `{ participantId? }` | `question_shown`, `timer_running`, `answer_revealed` → `punishment_board` | Без `participantId` берётся активный игрок. В раунде `super` недоступна |
| `open_punishment` | `{ punishmentId }` | `punishment_board` → `punishment_shown` | Помечает наказание сыгранным. Повторно → `409 ALREADY_PLAYED` |
| `open_super_punishment` | `{ punishmentId? }` | раунд `super`: `question_shown`, `timer_running`, `answer_revealed` → `punishment_shown` | Без `punishmentId` — случайное несыгранное. Кончились → `409 NO_MORE_PUNISHMENTS` |
| `restore_question` | `{ questionId }` | `board`, `round_intro` (статус не меняется) | «Камбэк»: ячейка снова доступна. Не сыгран → `409 NOT_PLAYED` |
| `restore_punishment` | `{ punishmentId }` | `board`, `punishment_board` (статус не меняется) | То же для наказания |

Изменения в старых командах:
- `show_board` работает и из `punishment_board`, `punishment_shown`. Вопрос остаётся сыгранным.
- `set_active` работает и в `punishment_board` и меняет того, кого наказывают.
- `next_round`, `goto_round` из статусов наказаний недоступны: сначала `show_board`.
- `finish` доступна и из них.
- `back` откатывает все новые шаги, включая `restore_*`.

Роли `admin` и `host` могут выполнять все команды.

### Очки за наказание

Выполнил — начисляет оператор вручную:

```
POST /api/sessions/:id/scores
{ "participantId": "…", "kind": "punishment", "delta": <punishment.pointsIfDone>, "punishmentId": "<punishment.id>" }
```

Не выполнил — ничего не отправляйте. Если `pointsIfDone` равен `null` (супернаказание без цены), кнопку «засчитать» не показывайте. Отмена — обычный `void`. `punishmentId` есть и в журнале начислений.

---

## 5. Снимок состояния: новые поля

```ts
punishments: {                    // только punishment_board и punishment_shown, иначе null
  categories: [{ id, title,
    cells: [{ punishmentId, price, played,
              punishment?: { title, description } }] }]   // только host
} | null

punishment: {                     // только punishment_shown, иначе null
  id, kind: "regular" | "super", title, description, price: number | null,
  participantId: string | null,   // кого наказываем
  forQuestionId: string | null,   // за какой вопрос
  mediaId?: string,               // URL — в snapshot.media[mediaId]
  pointsIfDone?: number | null    // только host
} | null

suggestedPunishmentPrice?: number                                  // только host: цена вопроса, за который наказывают
superPunishments?: [{ id, title, description, played }]            // только host, раунд super
```

| | screen | host |
|---|---|---|
| поле наказаний | только `price` и `played` | + названия и описания |
| карточка | только в `punishment_shown` | там же, + `pointsIfDone` |
| список супернаказаний | нет | в раунде `super` |

В статусах наказаний `board` и `question` равны `null`: экран рисует поле наказаний или карточку.

---

## 6. Коды ошибок (новые)

| HTTP | code | Когда |
|---|---|---|
| 409 | `ALREADY_PLAYED` | наказание уже сыграно |
| 409 | `NOT_PLAYED` | камбэк для несыгранного |
| 409 | `NO_MORE_PUNISHMENTS` | супернаказания кончились |
| 422 | `PUNISHMENT_NOT_FOUND` | такого наказания в игре нет |

---

## 7. Демо-игра

На сервере:

```bash
sudo docker compose exec app npm run seed:quiz
```

Создаёт игру «На слабо: демо» (`kind = na_slabo`): 4 темы × 100 / 250 / 500, супервопрос на 4 варианта, 3 категории наказаний × 3 цены, 2 супернаказания. Повторный запуск ничего не дублирует. Тексты демонстрационные, перед эфиром замените.
