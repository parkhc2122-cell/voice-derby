# 목소리 더비

교사가 경기 화면에서 방을 연 뒤, 학생은 QR을 찍고 닉네임을 입력합니다. 최대 48명이 네 팀에 자동 배정됩니다. 출발 후 학생은 마이크나 응원 버튼으로 팀 말을 가속합니다. 브라우저에서 계산한 소리 크기만 전송합니다.

## 배포

- [게임 실행](https://voice-derby-classroom.vercel.app/)
- [GitHub Pages 공유 링크](https://parkhc2122-cell.github.io/voice-derby/)

교사용 화면을 열어 둔 상태에서 학생들은 QR을 찍어 참가합니다. 두 링크 모두 같은 Vercel 방 API를 사용합니다.

Vercel Functions에 연결한 비공개 Vercel Blob이 방과 응원 데이터를 저장합니다. 방의 유효 시간은 8시간입니다. 코드와 함께 배포할 때는 프로젝트에 비공개 Blob 저장소를 연결해 `BLOB_READ_WRITE_TOKEN`을 설정합니다.
