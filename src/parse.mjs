// 카드·은행 알림 글에서 금액·상대(가맹점)·날짜를 뽑는다. 순수 함수라서 어디서든 시험할 수 있다.
// 어느 카드사·은행 앱인지 모르고도 읽을 수 있게, 앱 이름이 아니라 글의 모양(입금·출금·승인 같은 낱말)만 본다.

const AMOUNT = /(\d{1,3}(?:,\d{3})+|\d+)\s*원/g;
const SKIP_BEFORE = /(누적|잔액|잔여|한도|합계|포인트|적립|총)\s*[:：]?\s*$/;
// '출금 50,000'처럼 '원'이 없는 은행 알림용: 방향 낱말 바로 뒤의 숫자
const AMOUNT_AFTER_WORD =
  /(?:입금|출금|송금|이체|인출|결제)\s*[:：]?\s*(\d{1,3}(?:,\d{3})+|\d{3,})(?![\d\/:.\-*])/;

/** 서버에 남겨도 되게 다듬기: 잔액과 계좌번호 꼴을 지운다 */
export function scrubAlert(raw) {
  return String(raw ?? "")
    .replace(/(잔액|잔여|출금가능액?|지급가능액?)\s*[:：]?\s*[\d,]+\s*원?/g, " ")
    .replace(/\d[\d*]*(?:-[\d*]+){1,4}/g, " ")
    .replace(/\d*\*{2,}\d*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 못 읽은 알림을 나중에 고칠 때 쓰는 '모양만 남긴 글': 숫자를 모두 0으로 가린다. 인증번호 글은 남기지 않는다. */
export function alertShape(raw) {
  const text = String(raw ?? "");
  if (/인증|OTP|비밀번호|보안\s*코드|승인\s*번호|일회용/i.test(text)) return null;
  return scrubAlert(text).replace(/\d/g, "0").slice(0, 200) || null;
}

// 통장 알림에서 상대 이름이 아닌 낱말들
const BANK_WORDS =
  /입출금\s*통장|입출금|\S*통장|\S*은행|카카오뱅크|토스뱅크|케이뱅크|입금|출금|송금|인출|이체|타행|당행|자동|오픈뱅킹|인터넷뱅킹|스마트뱅킹|폰뱅킹|받았어요|받았습니다|보냈어요|보냈습니다|에서|으로|에게|(?<=\s|^)내(?=\s)/g;

/** 한국 시간 기준 오늘 날짜 (YYYY-MM-DD) */
export function todayKST(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

export function parseAmount(value) {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const digits = String(value ?? "").replace(/[^\d]/g, "");
  return digits ? Number(digits) : null;
}

export function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(value + "T00:00:00Z");
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value ? null : value;
}

/** 가맹점(상대) 이름: 알려진 조각을 지우고 남는 글 */
function cleanTitle(text) {
  return text
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\(?Web발신\)?/gi, " ")
    .replace(/(누적|잔액|잔여|한도|합계|총|출금가능액?|지급가능액?)\s*[:：]?\s*[\d,]+\s*원?/g, " ")
    .replace(/\d[\d*]*(?:-[\d*]+){1,4}/g, " ")
    .replace(/\d*\*{2,}\d*/g, " ")
    .replace(/[\d,]+\s*원(?:[을이은](?=\s|$))?/g, " ")
    .replace(/\d{1,2}[\/.]\d{1,2}\.?\s+\d{1,2}:\d{2}(:\d{2})?/g, " ")
    .replace(/\d{1,2}:\d{2}(:\d{2})?/g, " ")
    .replace(/\S*\*\S*\s*님?/g, " ")
    .replace(/\S+\s?님(?=[\s,]|$)/g, " ")
    .replace(/일시불|할부|\d+\s*개월|무이자/g, " ")
    .replace(/체크\s*카드|신용\s*카드|(?:현대|삼성|신한|KB국민|국민|롯데|하나|우리|BC|비씨|NH농협|농협|씨티|IBK기업|기업|수협)카드\s?[A-Za-z0-9]*|해외|국내|체크|신용/g, " ")
    .replace(/승인|결제|사용|이용|완료|내역|안내|되었습니다|됐습니다|했습니다|하였습니다/g, " ")
    .replace(BANK_WORDS, " ")
    .replace(/\(\s*\d*\s*\)/g, " ")
    .replace(/(?<![\d가-힣A-Za-z])\d{1,3}(?:,\d{3})+(?![\d가-힣A-Za-z])/g, " ")
    .replace(/[→>←<|\/]+/g, " ")
    .replace(/[,·|:：\-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.!?,]+|[\s.!?,]+$/g, "")
    .replace(/^(?:NH농협|농협|NH|KB국민|KB|국민|신한|우리|하나|IBK기업|IBK|기업|수협|우체국|새마을금고|토스|카카오)\s+/, "")
    .slice(0, 60);
}

/**
 * kind: 'payment' = 카드 결제, 'withdraw' = 통장 출금, 'deposit' = 통장 입금,
 *       'card_bill' = 카드값이 통장에서 나간 것(카드 결제와 겹치므로 적지 않음),
 *       'unknown' = 금액은 있지만 들어온 돈인지 나간 돈인지 글로는 알 수 없음(단축어가 물어본다)
 * @returns {{ kind: 'payment'|'withdraw'|'deposit'|'card_bill'|'unknown'|'cancel'|'declined'|'other', amount: number|null,
 *            title: string, spent_on: string }}
 */
export function parseCardAlert(raw, now = new Date()) {
  const text = String(raw ?? "").replace(/\r/g, "").trim();
  const today = todayKST(now);

  // 금액: '누적 1,234,567원' 같은 합계는 건너뛴다
  let amount = null;
  for (const m of text.matchAll(AMOUNT)) {
    const before = text.slice(Math.max(0, m.index - 8), m.index);
    if (SKIP_BEFORE.test(before)) continue;
    amount = Number(m[1].replace(/,/g, ""));
    break;
  }
  if (amount == null) {
    const m = text.match(AMOUNT_AFTER_WORD);
    if (m) amount = Number(m[1].replace(/,/g, ""));
  }

  // 날짜: '12/14 13:05' 또는 '12.14 13:05' 꼴. 없으면 오늘.
  let spentOn = today;
  const dm = text.match(/(\d{1,2})[\/.](\d{1,2})\.?\s+\d{1,2}:\d{2}/);
  if (dm) {
    const month = Number(dm[1]);
    const day = Number(dm[2]);
    let year = Number(today.slice(0, 4));
    // 1월 초에 온 12월 결제 알림은 작년으로 본다
    if (month - Number(today.slice(5, 7)) > 6) year -= 1;
    const candidate = validDate(
      `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    );
    if (candidate) spentOn = candidate;
  }

  // 통장 알림의 방향: '입출금통장' 같은 이름은 빼고, 먼저 나온 낱말을 따른다
  const plain = text.replace(/입출금/g, " ");
  // '입금'·'출금'이 있으면 그걸 따르고('타행이체 입금'은 입금), 없을 때만 다른 낱말을 본다
  const clear = plain.match(/입금|출금/);
  let bank = null;
  if (clear) bank = clear[0] === "입금" ? "deposit" : "withdraw";
  else if (/받았/.test(plain)) bank = "deposit";
  else if (/송금|인출|보냈|이체/.test(plain)) bank = "withdraw";
  // 이자가 들어온 알림('예금이자', '결산이자')은 입금으로 본다. '대출이자'는 나가는 돈일 수 있어 여기서 정하지 않는다.
  else if (/(?:예금|적금|결산)\s*이자/.test(plain)) bank = "deposit";

  let kind = "other";
  if (/취소/.test(text)) kind = "cancel";
  else if (/거절|승인\s*불가|실패|한도\s*초과|잔액\s*부족/.test(text)) kind = "declined";
  else if (/예정|청구|명세|이벤트|혜택|할인|쿠폰|광고/.test(text)) kind = "other";
  else if (amount != null && bank && !/승인/.test(text)) {
    kind = bank === "withdraw" && /카드/.test(text) && !/체크\s*카드/.test(text)
      ? "card_bill"
      : bank;
  // '보험료 납부' 같은 안내는 적지 않는다. 다만 카드의 '자동납부 승인'은 카드로 실제 결제된 것이라 아래에서 결제로 읽는다.
  } else if (/납부/.test(text) && !/승인/.test(text)) kind = "other";
  else if (amount != null && /승인|결제|사용|이용/.test(text)) kind = "payment";
  // 금액은 있는데 들어온 돈인지 나간 돈인지 알 수 없는 알림: 버리지 않고 사람에게 물어본다
  else if (amount != null) kind = "unknown";

  // 가맹점: 카드 승인 알림은 '승인' 뒤쪽만 본다(앞쪽은 내 이름과 카드 이름). 남는 게 없으면 글 전체에서 찾는다.
  const title = (kind === "payment" && text.includes("승인")
    ? cleanTitle(text.slice(text.indexOf("승인") + 2))
    : "") || cleanTitle(text);

  return { kind, amount, title, spent_on: spentOn };
}

