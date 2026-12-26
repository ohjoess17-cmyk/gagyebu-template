# 개발 안내

빌드 단계가 없는 자바스크립트예요. 화면은 `public/`, 서버는 `src/`이고 Cloudflare Workers와 D1(SQLite)에서 돌아요.

| 파일 | 하는 일 |
|---|---|
| `src/worker.mjs` | 입구. `/api/` 요청을 나누고, 1분마다 `push-due.mjs`를 돌려요 |
| `src/schema.mjs` | 표의 모양. 첫 요청 때 표를 스스로 만들어요 (따로 돌릴 SQL 없음) |
| `src/db.mjs` | 데이터베이스 도구와 로그인 표(세션) |
| `src/passkey.mjs`, `seed.mjs` | 처음 설정, Face ID, 등록 코드, 기본 분류 |
| `src/data.mjs` | 앱이 표를 읽고 쓰는 입구. 허락한 표와 열만 닿아요 |
| `src/notion*.mjs` | 노션 표 만들기, 기록 옮기기, 읽고 쓰기 |
| `src/record.mjs`, `parse.mjs` | 단축어 입구, 카드·은행 알림 글 읽기 |
| `src/push*.mjs` | 폰 알림 |
| `install.mjs` | 받은 사람의 Cloudflare 계정에 설치. `AGENTS.md`는 AI가 읽는 설치 순서 |
| `public/js/calc.js` | 계산만 하는 함수 (화면과 분리) |
| `public/js/app.js` | 화면 |

```sh
npm install
echo 'SETUP_CODE="내가-정한-암호"' > .dev.vars
npm run dev     # http://localhost:8787
npm test        # Node 22 이상
```

- 이미 쓰는 표에 열을 더할 때는 `SCHEMA_VERSION`을 올리고, `ensureSchema`에 `alter table`을 넣어 주세요. 지금은 없는 표만 만들어요.
- 알림을 잘못 읽는 카드사가 있으면 `src/parse.mjs`를 고치고 `test/parse.test.mjs`에 이름과 번호를 지운 예시를 더해 주세요.
- 무료 요금제의 한계: 요청 하나에 계산 시간 10ms, 바깥 연결 50번. 노션으로 옮기기를 나눠 하는 이유예요.
- `index.html`의 보안 정책 때문에 바깥 스크립트와 인라인 스크립트는 돌지 않아요.
- 설치 프로그램은 로그인할 때 권한 다섯 가지(계정·사용자 보기, Workers, D1)만 달라고 해요. `wrangler.mine.jsonc`는 설치할 때 생기는 내 설정이라 나누지 마세요.
- 설치하는 길은 두 가지예요. 컴퓨터에서는 `install.mjs`, 폰에서는 "Deploy to Cloudflare" 버튼. 버튼은 `wrangler.jsonc`, `.dev.vars.example`, `package.json`의 `cloudflare` 설명을 읽어요. 이름 `gagyebu`를 바꾸면 두 길이 서로를 못 알아봐요.
