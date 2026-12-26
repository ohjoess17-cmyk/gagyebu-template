# 안에 든 다른 사람의 코드

아래 파일은 고치지 않고 그대로 넣었어요. 모두 나눠 주는 것을 허락하는 조건이에요.

## 이 저장소에 들어 있는 것 (`public/js/vendor/tesseract/`)

카드 앱 캡처의 글자를 폰 안에서 읽는 도구예요.

| 파일 | 출처 | 이용 조건 |
|---|---|---|
| `tesseract.min.js`, `worker.min.js` | npm `tesseract.js` 7.0.0 | Apache-2.0 (`LICENSE-Apache-2.0.txt`). 함께 묶인 작은 코드의 표시는 `*.LICENSE.txt` |
| `tesseract-core-lstm.wasm.js` | npm `tesseract.js-core` 7.0.0 (Tesseract OCR과 Leptonica 등 포함) | Apache-2.0. Leptonica는 BSD-2-Clause |
| `kor.traineddata` | npm `@tesseract.js-data/kor` 1.0.0 (Tesseract의 한국어 글자 자료) | 꾸러미는 MIT, 원래 글자 자료(tessdata)는 Apache-2.0 |

<details>
<summary>Leptonica (BSD-2-Clause)</summary>

```
Copyright (C) 2001-2020 Leptonica.  All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:
1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.
2. Redistributions in binary form must reproduce the above
   copyright notice, this list of conditions and the following
   disclaimer in the documentation and/or other materials
   provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL ANY
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY
OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

</details>

## 설치할 때 내려받는 것

| 꾸러미 | 쓰임 | 이용 조건 |
|---|---|---|
| `@simplewebauthn/server` 14.2.1 | Face ID(패스키) 확인 | MIT (딸린 꾸러미는 MIT, BSD-3-Clause, 0BSD, Apache-2.0) |
| `wrangler` 4.177.0 | Cloudflare에 올리는 도구 | MIT 또는 Apache-2.0 |
