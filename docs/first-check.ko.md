# 처음으로 저장한 코드를 검증해 보세요

[English](first-check.md) · [한국어 입문](start.ko.md) · [CLI 명령어](cli.md)

Sidefang이 자체적으로 사용하는 [엔진](../engine/src/main.rt)을 예제로 시작합니다. 기존 AnTT 코드에서 이 엔진을 불러올 수 있도록 [빌드 설정](../engine/BUILD.bazel)에 크레이트 이름을 `proofline`으로 남겨 두었습니다. 터미널만 있으면 됩니다. 편집기나 AI 계정은 필요하지 않습니다.

## 1. 컴파일러 없이 둘러보기

설치 전에 [브라우저 예제](https://maokami.github.io/sidefang/#overflow_add-total)에서 미리 기록한 증명을 살펴보세요. 로컬에서 따라 하려면 Node.js 20 이상과 npm을 준비하고, 신뢰할 수 있는 Sidefang의 main 브랜치를 새 디렉터리에 받아 두세요. 아래 명령은 저장소 최상위 디렉터리에서 실행합니다. npm은 패키지를 내려받을 수 있으며 해당 디렉터리의 `node_modules`를 교체합니다.

```sh
npm ci --ignore-scripts --include=dev
npm run build
bin/sidefang dashboard --crate engine
```

목록에는 Sidefang이 `proofs/`에서 읽어 낸 항목이 표시됩니다. 엔진은 보조 정리와 기본 전술을 활용합니다. 따라서 답안 목록이 비어 있어도 실제 증명 상태는 별도로 검사해야 합니다.

## 2. 준비 상태 확인하기

저장소 최상위 디렉터리에서 새 셸을 열어 주세요. 이미 호환되는 도구를 신뢰할 수 있는 경로에 설치했다면 `SIDEFANG_TOOLCHAIN`에 그 디렉터리의 절대 경로를 지정하세요.

```sh
export SIDEFANG_WORKSPACE="$PWD"
bin/sidefang doctor --crate engine
```

처음에는 `incomplete`와 종료 코드 2가 나올 수 있습니다. `blockers`에 표시되는 각 항목의 `action`을 확인해 주세요. `doctor`만 실행하면 필요한 파일이 있는지 살펴봅니다. `--crate`를 지정하면 저장된 소스와 BUILD 의존 관계를 읽고, 컴파일러와 검증에 필요한 파일의 해시가 [지원하는 배포본](adr/0003-build-inputs.md)과 일치하는지도 확인합니다. 이 과정에서 외부 프로그램을 실행하거나 패키지를 설치하지 않습니다.

| 표시된 항목 | 해결 방법 |
| --- | --- |
| `crate`, `build` | 검사할 크레이트의 BUILD 파일이 있는 디렉터리를 선택하세요. |
| `workspace`, `detached` | 크레이트와 그 의존성이 모두 포함된 작업 디렉터리의 절대 경로를 지정하세요. |
| `inputs` | 오류 원인과 [지원하는 소스 경로 및 BUILD 규칙](trial-dependencies.md#supported-build-inputs)을 확인하세요. |
| `reserved` | 표준 라이브러리와 이름이 겹치는 로컬 크레이트의 이름을 변경하세요. `@rattle//library/std`를 의존성으로 지정하는 것은 허용됩니다. |
| `adapter` | 같은 버전의 엔진 파일과 검증 스크립트 두 개를 복구하고 `tools/run-proof-trial.sh`의 실행 권한을 확인하세요. |
| `toolchain`, `reader`, `theorem-inputs`, `mismatch` | 기존 설치를 보존한 채 아래 절차로 별도 디렉터리에 설치하세요. 버전이 다른 파일을 섞지 마세요. |
| `docker` | 신뢰할 수 있는 Docker 실행 파일이 PATH에 있는지 확인하세요. |

## 3. 필요한 경우에만 설치하기

`configured`가 나왔다면 설치 단계를 건너뛰세요. Apple Silicon Mac에서도 검증은 Docker 안에서 Linux x86-64용 컴파일러로 실행합니다. Docker가 `linux/amd64` 컨테이너를 실행할 수 있고 로컬에 `debian:bookworm-slim` 이미지가 있는지 확인해 주세요.

아래 명령을 실행하면 Docker 이미지와 약 1GB의 배포 파일을 내려받습니다. 설치 스크립트는 배포 파일과 파일 목록, 개별 파일의 체크섬을 확인한 뒤 증명 정보를 읽을 도구를 빌드합니다. Docker, Bash, curl, zstd, tar, sha256sum 또는 shasum, 수 GB의 여유 공간이 필요합니다.

```sh
kit=$(mktemp -d) &&
  printf '%s\n' "$kit" &&
  docker pull --platform linux/amd64 debian:bookworm-slim &&
  bash tools/install-goals.sh "$kit/release" &&
  export SIDEFANG_TOOLCHAIN="$kit/release"
```

중간에 오류가 발생하면 다음 단계로 넘어가기 전에 해결하세요. 처음에 출력된 임시 디렉터리의 경로를 기록해 두세요. 기존 설치와 셸 시작 설정은 그대로 유지됩니다. 원래 환경으로 돌아가려면 새로 연 셸을 닫고, 사용을 마친 임시 디렉터리만 정리하세요. 계속 사용할 계획이라면 [설치 안내](guide.md#compiler-goals)를 참고하세요.

## 4. 검증하고 결과 재현하기

`configured`는 필요한 파일이 준비됐다는 뜻입니다. Docker의 실행 상태나 증명의 성공 여부는 아직 알 수 없습니다. 저장소와 도구, 로컬 이미지를 신뢰할 수 있다면 다음 명령을 실행하세요.

```sh
(
  set -e
  out=$(mktemp -d)
  printf 'Results in %s\n' "$out"
  bin/sidefang doctor --crate engine
  bin/sidefang verify --crate engine --receipt > "$out/check.json"
  cat "$out/check.json"
  bin/sidefang replay "$out/check.json" --crate engine
)
```

첫 결과에서 `status: "verified"`, `proofState: "crate"`, `verified: true`를 확인하세요. 이어서 같은 입력으로 다시 검증한 결과에는 `replayed: true`가 표시됩니다. 두 검사 모두 의존하는 크레이트의 계약이 성립한다고 가정합니다.

검증이 중단되면 처음에 출력된 디렉터리에서 `check.json`을 확인하세요. 소스나 검사기가 바뀌어 `stale`이 나오면 변경 사항을 검토한 뒤 처음부터 다시 검증해 주세요.

## 처음부터 설치하고 검증 시간을 재기

macOS 또는 Linux에서 위의 필수 도구를 준비하고 Docker를 시작하세요. 신뢰할 수 있는 Sidefang 저장소에서 다음 명령을 실행하면 [Linux CI와 같은 절차](../.github/workflows/first-check.yml)로 설치부터 재검증까지 확인할 수 있습니다.

```sh
bash test/first-check.sh
```

[검사 스크립트](../test/first-check.sh)는 현재 커밋을 임시 폴더에 풀어 사용합니다. 커밋하지 않은 변경 사항은 포함하지 않습니다. 빈 npm 캐시에서 시작해 지정된 버전의 도구를 새로 다운로드합니다. Linux amd64용 Debian 이미지가 있으면 재사용하고, 없으면 내려받습니다. 실행이 끝나면 임시 복사본과 도구, 검사 기록을 정리합니다. 내려받은 이미지는 Docker에 남습니다. 기존 Sidefang 설치와 셸 설정은 그대로 유지됩니다.

로그에서 각 단계의 소요 시간과 누적 시간을 확인하세요. `verified` 행의 `total`이 첫 검증까지 걸린 시간입니다. 이후 별도의 CLI 프로세스에서 다시 검증하고 사전 점검 결과와 두 검증 기록의 입력이 일치하는지 확인합니다. 저장소를 내려받고 필수 도구를 설치하거나 Docker를 시작하는 시간은 측정에서 제외됩니다.
