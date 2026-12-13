# «На слабо»: что нужно изменить в API квиза

Второй фронт «На слабо» работает на том же бэке, что и «Тіл ұшында» (авторизация, медиа, игроки, сессии, WebSocket остаются). От «Своя игра» его отличает блок **наказаний**: если игрок не ответил на вопрос, у него есть шанс «отыграть» очки наказанием. Ниже сверка с текущим API (по `/docs/json` и `QUIZ_API.md`) и список нововведений. Все изменения **обратно совместимы**: старый фронт про наказания ничего не знает и работать не перестанет.

## 1. Что в API уже есть и менять не нужно

| Что нужно «На слабо» | Как это закрыто сейчас |
|---|---|
| Поле: темы × цены (100 / 250 / 500) | Цена вопроса — любое целое > 0, ограничений нет |
| Супервопрос с 4 вариантами ответа | Механика `options` (2–8 вариантов, один верный) |
| Игроки, фото, стартовые баллы | Есть |
| Очки вручную, отмена, правка | Есть (`/scores`, `/scores/set`, `void`) |
| Победителя определяет ведущий по баллам | Автоподсчёта не нужно: в снимке есть `players[].score` |
| Откат шага, переход к раунду | `back`, `goto_round` |
| Вопрос не возвращается после неверного ответа | Так и работает: `open_question` помечает вопрос сыгранным |

## 2. Чего нет (то, что нужно добавить)

Сейчас в API: статусы `idle … finished` (8 штук), раунды `standard` и `final`, виды очков `correct | wrong | bonus | penalty | manual`, команд 22. Слова «наказание» и `restore` в схеме нет. Нужно добавить:

### 2.1. Разделение игр двух шоу
`games.kind` (строка, по умолчанию `standard`; для «На слабо» — `na_slabo`).
- `POST /games` принимает `kind`; `PATCH` не меняет его.
- `GET /games?kind=na_slabo` фильтрует список. Без параметра возвращает всё, как сейчас.
- Зачем: админка у обоих шоу общая, списки игр не должны перемешиваться.

### 2.2. Наказания (данные)
Наказания устроены как поле вопросов: категории по строкам, в каждой несколько наказаний с ценой (те же 100 / 250 / 500).

Новые сущности (принадлежат игре, каскадное удаление, копируются в `POST /games/:id/duplicate`):

| Таблица | Поля |
|---|---|
| `punishment_categories` | game_id, order, title |
| `punishments` | category_id, order, price (int > 0), title, description (текст), media_id (nullable, любой тип медиа) |
| `super_punishments` | game_id, order, title, description, media_id (nullable), price (int, nullable: если задано, за выполнение начисляются очки) |
| `session_played_punishments` | session_id, punishment_id: какие наказания уже сыграны (и для обычных, и для супер) |

Ограничения: категорий в игре до 6, наказаний в категории до 10, `price` целое > 0. Нельзя удалить медиа, которое используется в наказании (`409 MEDIA_IN_USE`, как у вопросов). Игру с активной сессией править нельзя (`GAME_IN_USE`, как сейчас).

Эндпоинты (admin), по аналогии с темами и вопросами:

| Метод | Путь |
|---|---|
| POST | `/api/games/:id/punishment-categories` · PATCH, DELETE `/api/punishment-categories/:id` · PUT `/api/games/:id/punishment-categories/order` `{ ids }` |
| POST | `/api/punishment-categories/:id/punishments` · PATCH, DELETE `/api/punishments/:id` · PUT `/api/punishment-categories/:id/punishments/order` `{ ids }` |
| POST | `/api/games/:id/super-punishments` · PATCH, DELETE `/api/super-punishments/:id` · PUT `/api/games/:id/super-punishments/order` `{ ids }` |

`GET /api/games/:id` дополнить:

```json
{
  "kind": "na_slabo",
  "rounds": [ … ],
  "punishmentCategories": [
    { "id": "…", "order": 0, "title": "Пельмени судьбы",
      "punishments": [
        { "id": "…", "order": 0, "price": 100, "title": "Пельмени судьбы",
          "description": "Игрок должен выпить колу, где вместо льда замороженные пельмени", "mediaId": null }
      ] }
  ],
  "superPunishments": [
    { "id": "…", "order": 0, "title": "…", "description": "…", "mediaId": null, "price": null }
  ]
}
```

### 2.3. Супераунд
Новый тип раунда `rounds.type = 'super'` (рядом со `standard` и `final`).
- В раунде одна тема и один вопрос; валидация: вопрос `kind = options`, **ровно 4 варианта, ровно один верный**.
- Ставок и финалистов нет: вопрос открывается сразу в фазе `play`, как обычный.
- Если на супервопрос не ответили, вместо обычных наказаний открываются **супернаказания** (см. 2.4).

### 2.4. Ход игры: статусы и команды
Новые статусы: `punishment_board` (на экране поле наказаний) и `punishment_shown` (на экране карточка наказания).

Новые команды (все через `POST /sessions/:id/commands`, увеличивают `version`, пишутся в историю для `back`, поддерживают `expectedVersion`):

| Команда | payload | Откуда → куда | Что делает |
|---|---|---|---|
| `open_punishments` | `{ participantId? }` | `question_shown`, `timer_running`, `answer_revealed` (раунд не `super`) → `punishment_board` | Открывает поле наказаний. Наказываемый игрок: `participantId`, иначе текущий активный. Запоминает вопрос, за который наказывают. Вопрос остаётся сыгранным |
| `open_punishment` | `{ punishmentId }` | `punishment_board` → `punishment_shown` | Показывает карточку наказания, помечает его сыгранным. `409 ALREADY_PLAYED`, если уже было |
| `open_super_punishment` | `{ punishmentId? }` | `question_shown`, `timer_running`, `answer_revealed` (раунд `super`) → `punishment_shown` | Показывает супернаказание. Без `punishmentId` сервер выбирает случайное несыгранное. `409 NO_MORE_PUNISHMENTS`, если все сыграны |
| `show_board` (расширить) | — | добавить исходные статусы `punishment_board`, `punishment_shown` → `board` | Возврат на поле. Вопрос при этом остаётся сыгранным |
| `restore_question` | `{ questionId }` | `board`, `round_intro` → тот же статус | «Камбэк»: снимает у вопроса пометку «сыгран». `409 NOT_PLAYED`, если он не был сыгран; `409 INVALID_TRANSITION`, если вопрос сейчас открыт |
| `restore_punishment` | `{ punishmentId }` | `board`, `punishment_board` → тот же статус | То же для наказания |

Прочее: `finish` допустим из новых статусов; `next_round` и `goto_round` из новых статусов недоступны (сначала `show_board`); `set_active` допустим в `punishment_board`. `back` откатывает и новые шаги, в том числе `restore_*`. Команды `restore_*` доступны ролям `admin` и `host` (оператор — это и есть «админ»).

Схему переходов лучше править в существующей таблице переходов движка, новые статусы добавить в `QuizSnapshot.status`.

### 2.5. Очки за наказания
- Новый вид очков: `kind = 'punishment'` в `POST /sessions/:id/scores` и в журнале; в `score_events` добавить `punishment_id` (nullable), как `question_id`.
- Сценарий оператора: не ответил на вопрос за 500 → `open_punishments` → `open_punishment` → игрок выполнил → `POST /scores { kind: 'punishment', delta: 500, punishmentId }`. Не выполнил — ничего не начисляется.
- В снимке для пульта в `punishment` приходит `pointsIfDone` (= цена наказания, у супернаказания `price` или `null`) для кнопки «засчитать».

### 2.6. Снимок состояния (`QuizSnapshot`)
Новые поля:

```ts
punishments: {                      // в статусах punishment_board и punishment_shown, иначе null
  categories: [{
    id, title,
    cells: [{
      punishmentId, price, played,
      punishment?: { title, description }   // только для пульта
    }]
  }]
} | null

punishment: {                       // только в punishment_shown, иначе null
  id, kind: 'regular' | 'super',
  title, description, price: number | null,
  participantId: string | null,     // кого наказываем
  forQuestionId: string | null,
  mediaId?: string,
  pointsIfDone?: number | null      // только для пульта
} | null

suggestedPunishmentPrice?: number   // только для пульта: цена вопроса, за который наказывают
superPunishments?: [{ id, title, description, played }]   // только для пульта, раунд super
```

Правила видимости: экран в `punishment_board` видит только цены и `played` (названия и описания скрыты, как содержимое вопросов в сетке); карточку (`title`, `description`, медиа) экран получает только в `punishment_shown`. Файлы наказаний попадают в `snapshot.media`. Пульт видит всё сразу, включая названия в ячейках.

## 3. Тесты и seed
- Движок: каждый новый переход допустимый и недопустимый, `back` через `open_punishments` и `restore_*`, повторное открытие наказания (`ALREADY_PLAYED`), `restore_question` на несыгранном вопросе и на открытом, случайный выбор супернаказания.
- Видимость: экран не получает названий наказаний до `punishment_shown`.
- Очки: `kind = 'punishment'` с `punishmentId`, отмена.
- Seed `seed:quiz` (демо-игра «На слабо», `kind = na_slabo`): 4 темы × 100 / 250 / 500, 3–4 категории наказаний × 3 цены, 2 супернаказания, раунд `super` с вопросом на 4 варианта.
- OpenAPI: новые команды, статусы, `kind` игры, схемы наказаний.

## 4. Что **не** меняется
Авторизация, роли, медиа, игроки, механики вопросов, WebSocket (формат тот же, меняется только содержимое снимка), CORS (второй фронт на том же домене `kusochek-humora.github.io`, отличается только путь), `screenUrl` (фронт собирает ссылку экрана сам и это поле игнорирует).

## 5. Допущения, которые подтвердит заказчик
1. Наказания сыгранные один раз больше не повторяются (камбэк возвращает).
2. Выбрать можно наказание любой цены; цена вопроса, за который наказывают, только подсказка (`suggestedPunishmentPrice`).
3. За супернаказание очки не начисляются, пока в поле `price` не задано число.
4. Один супервопрос на игру.
