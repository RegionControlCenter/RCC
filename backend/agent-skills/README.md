# RCC 운영 스킬 팩 (OpenClaw skills)

RCC 내장 AI 에이전트가 쓰는 운영 지식/절차. 저장소에서 버전 관리하고, 백엔드가
`polyon-rcc-agent/polyon-agent-skills` ConfigMap으로 게시해 게이트웨이에 **읽기 전용**으로
마운트한다(`skills.load.extraDirs`). 관리 → AI 에이전트 → 스킬·도구에서 켜고 끈다(허용 목록 안에서만).

규칙: 비밀값·접속정보를 넣지 않는다. 사용하는 도구는 rccops 읽기 도구와 `propose_change`뿐이다.
내용을 바꾸면 frontmatter `version`을 올린다(게이트웨이 롤링 기준).
