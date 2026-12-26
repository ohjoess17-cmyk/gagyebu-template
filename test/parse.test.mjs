// 카드 알림 글 읽기 시험
import assert from "node:assert/strict";
import { alertShape, parseAmount, parseCardAlert, scrubAlert, todayKST, validDate } from "../src/parse.mjs";

const now = new Date("2026-12-14T05:00:00Z"); // 한국 시간 12월 14일 오후 2시
const p = (s) => parseCardAlert(s, now);

assert.equal(todayKST(now), "2026-12-14");
assert.equal(todayKST(new Date("2026-12-14T15:30:00Z")), "2026-12-15");

assert.deepEqual(p("[신한카드] 승인\n홍*동님\n12,300원 일시불\n12/14 13:05\n스타벅스코리아\n누적 1,234,567원"),
  { kind: "payment", amount: 12300, title: "스타벅스코리아", spent_on: "2026-12-14" });
assert.deepEqual(p("신한카드 M 승인 홍*동 12,300원 일시불 12/14 13:05 스타벅스코리아 누적1,234,567원"),
  { kind: "payment", amount: 12300, title: "스타벅스코리아", spent_on: "2026-12-14" });
assert.deepEqual(p("홍*동님, 4,500원 결제되었습니다. GS25 강남점"),
  { kind: "payment", amount: 4500, title: "GS25 강남점", spent_on: "2026-12-14" });
assert.deepEqual(p("[Web발신]\n신한카드 승인\n김*수\n27,000원 03개월\n12/13 23:50\n동네마트"),
  { kind: "payment", amount: 27000, title: "동네마트", spent_on: "2026-12-13" });
// 누적 금액이 먼저 나와도 결제 금액을 고른다
assert.equal(p("승인 누적 900,000원 3,000원 12/14 09:00 편의점").amount, 3000);
// 1월 초에 온 12월 결제는 작년 날짜
assert.equal(parseCardAlert("승인 1,000원 12/31 23:59 카페", new Date("2027-01-01T01:00:00Z")).spent_on, "2026-12-31");
// 기록하지 않는 것들
assert.equal(p("신한카드 취소 홍*동 12,300원 12/14 13:10 스타벅스코리아").kind, "cancel");
// 카드 자동납부 승인: 카드로 결제된 것이라 결제로 읽는다
assert.deepEqual(p("자동납부 승인\n홍*동님\n하늘통신\n12월-인터넷\n31,000원"),
  { kind: "payment", amount: 31000, title: "하늘통신 12월 인터넷", spent_on: "2026-12-14" });
assert.deepEqual(p("자동납부 승인 홍*동님 하늘통신 12월-인터넷 31,000원"),
  { kind: "payment", amount: 31000, title: "하늘통신 12월 인터넷", spent_on: "2026-12-14" });
assert.equal(p("자동납부 승인 취소 홍*동님 하늘통신 12월-인터넷 31,000원").kind, "cancel");
assert.equal(p("보험료 10,400원 납부").kind, "other");
assert.equal(p("자동납부 예정 안내 홍*동님 하늘통신 31,000원").kind, "other");
assert.equal(p("승인거절 한도초과 12,300원").kind, "declined");
assert.equal(p("12월 결제예정금액은 345,000원입니다").kind, "other");
assert.equal(p("이벤트! 5만원 이상 결제하면 5,000원 할인").kind, "other");
assert.equal(p("새 소식이 있어요").kind, "other");
assert.equal(p("").kind, "other");

assert.equal(parseAmount("12,300원"), 12300);
assert.equal(parseAmount(4500), 4500);
assert.equal(parseAmount(""), null);
assert.equal(validDate("2026-12-14"), "2026-12-14");
assert.equal(validDate("2026-02-30"), null);
assert.equal(validDate("12/14"), null);

// ── 은행 알림: 어느 은행인지 몰라도 입금·출금 낱말로 읽는다 (지어낸 예시 글) ──
const k = (s) => { const r = p(s); return [r.kind, r.amount, r.title]; };
assert.deepEqual(k("[신한은행] 출금 50,000원 12/14 13:02 110-***-123456 김철수 잔액 1,234,567원"), ["withdraw", 50000, "김철수"]);
assert.deepEqual(k("[KB]12/14 13:02 123456**789 김철수 출금 50,000 잔액 1,234,567"), ["withdraw", 50000, "김철수"]);
assert.deepEqual(k("농협 출금50,000원 12/14 13:02 302-****-1234-56 김철수 잔액1,234,567원"), ["withdraw", 50000, "김철수"]);
assert.deepEqual(k("출금 12,000원\n스타벅스 | 입출금통장(1234)"), ["withdraw", 12000, "스타벅스"]);
assert.deepEqual(k("30,000원 출금 | 토스뱅크 통장 → 김철수"), ["withdraw", 30000, "김철수"]);
assert.deepEqual(k("[우리은행] 12/14 13:02 입금 100,000원 박영희 잔액 1,334,567원"), ["deposit", 100000, "박영희"]);
assert.deepEqual(k("입금 50,000원\n박영희 → 내 입출금통장(1234)"), ["deposit", 50000, "박영희"]);
assert.deepEqual(k("타행이체 입금 2,500,000원 (주)회사 잔액 3,000,000원"), ["deposit", 2500000, "(주)회사"]);
assert.equal(p("[신한은행] 출금 50,000원 12/13 09:00 김철수").spent_on, "2026-12-13");
// 상대 이름이 없으면 제목은 비고, 입구에서 '출금'·'입금'으로 채운다
assert.deepEqual(k("출금 5,000원 잔액 10,000원"), ["withdraw", 5000, ""]);
// 카드값이 통장에서 나간 건 카드 결제와 겹치니 적지 않는다. 체크카드는 적는다.
assert.equal(p("출금 345,000원 신한카드 잔액 1,000,000원").kind, "card_bill");
assert.deepEqual(k("체크카드 출금 5,000원 스타벅스"), ["withdraw", 5000, "스타벅스"]);
// 기록하지 않는 은행 알림
assert.equal(p("12/20 자동이체 출금 예정 50,000원").kind, "other");
assert.equal(p("잔액 부족으로 출금 50,000원 실패").kind, "declined");
assert.equal(p("인증번호 123456 을 입력해 주세요").kind, "other");
assert.equal(p("입금 취소 50,000원").kind, "cancel");
// 카드 알림은 예전처럼 읽는다
assert.equal(p("신한카드 M 승인 홍*동 12,300원 일시불 12/14 13:05 스타벅스코리아").kind, "payment");

// 서버에 남기는 글에서 잔액·계좌번호를 지운다
assert.equal(scrubAlert("[신한은행] 출금 50,000원 110-***-123456 김철수 잔액 1,234,567원"), "[신한은행] 출금 50,000원 김철수");
assert.equal(scrubAlert("[KB]12/14 13:02 123456**789 김철수 출금 50,000 잔액 1,234,567"), "[KB]12/14 13:02 김철수 출금 50,000");
assert.equal(alertShape("새 소식 3건, 12/14 확인"), "새 소식 0건, 00/00 확인");
assert.equal(alertShape("인증번호 123456"), null);
// 이자가 들어온 알림은 '입금' 낱말이 없어도 입금으로 읽는다. 통장 이름 '입출금'은 제목에 남지 않는다 (지어낸 예시 글)
assert.deepEqual(k("123원 예금이자 입출금(1234) 12.19 01:21"), ["deposit", 123, "예금이자"]);
assert.equal(p("123원 예금이자 입출금(1234) 12.19 01:21").spent_on.slice(5), "12-19");
assert.deepEqual(k("결산이자 1,234원 저축예금(5678)"), ["deposit", 1234, "결산이자 저축예금"]);
// 금액은 있는데 들어온 돈인지 나간 돈인지 알 수 없으면 버리지 않고 'unknown' (단축어가 물어본다)
assert.deepEqual(k("50,000원 김철수 입출금(1234) 12.19 13:05"), ["unknown", 50000, "김철수"]);
assert.equal(p("대출이자 12,000원 입출금(1234)").kind, "unknown");
// 금액이 없거나 안내·광고인 글은 여전히 적지 않는다
assert.equal(p("새 소식이 있어요").kind, "other");
assert.equal(p("12월 결제예정금액은 345,000원입니다").kind, "other");
// 다른 카드사 알림의 흔한 꼴 (지어낸 예시 글)
assert.deepEqual(k("[Web발신]\n신한카드(1234)승인 홍*동 12,300원(일시불)12/14 13:05 하늘카페 누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("[Web발신]\n삼성1234승인 홍*동\n12,300원 일시불\n12/14 13:05 하늘카페\n누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("KB국민카드1234승인\n홍*동님\n12,300원 일시불\n12/14 13:05\n하늘카페\n누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("[Web발신]\n하늘카페\n12,300원 승인\n홍*동 롯데1*2*\n일시불, 12/14 13:05\n누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("[Web발신]\n우리(1234)승인\n홍*동님\n12,300원 일시불\n12/14 13:05\n하늘카페\n누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("하나1*2*승인 홍*동 12,300원 일시불 12/14 13:05 하늘카페 누적1,234,567원"), ["payment", 12300, "하늘카페"]);
assert.deepEqual(k("롯데카드 결제 12,300원 하늘카페"), ["payment", 12300, "하늘카페"]);
console.log("parse OK");
