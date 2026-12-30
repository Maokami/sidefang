# Sidefang으로 Rattle과 AnTT 읽기

[설치 없이 체험하기](https://maokami.github.io/sidefang/) · [사람과 AI가 함께 증명 검토하기](start.ko.md) · [영문 소개](../README.md) · [설치](guide.md#install) · [기존 Proofline 설정](migration.md)

자식 노드의 값을 하나씩 더하는 루프가 있습니다. 합계를 저장하는 `u8`의 최댓값은 255입니다. 루프가 한 번 돌 때마다 합계가 이 범위를 넘지 않는다는 걸 어떻게 확인할 수 있을까요?

Neovim에서 Rattle의 `+=`에 커서를 놓아 보세요. Sidefang은 컴파일러가 이 덧셈에 대해 요구하는 조건을 보여 줍니다. 그 조건을 증명한 AnTT 코드가 어디 있는지, 어떤 가정을 쓸 수 있는지도 같은 화면에서 확인할 수 있습니다.

**Docker 없이 먼저 써 보기**

Node.js 20 이상과 Neovim 0.11 이상을 설치했다면 [저장소의 데모](../README.md#try-it-locally)를 실행해 보세요. Sidefang 자체의 Rattle 계약에서 `gd`를 누르면 AnTT로 정의한 `merge`가 열립니다. `Ctrl-O`로 돌아오고 `:qa`로 데모를 닫으세요. 아래 화면처럼 직접 목표와 가정을 조회하려면 [컴파일러 도구](guide.md#compiler-goals)와 [드라이버](design.md#compiler-session)도 필요합니다.

**브라우저에서 목표 네 개 살펴보기**

[브라우저 예제](https://maokami.github.io/sidefang/#overflow_add-total)에서 `at`을 누르고 `sum()`을 두 번 누른 뒤 `+=`를 선택해 보세요. 오른쪽에 표시되는 가정이 순서대로 11개, 12개, 12개, 13개입니다. 마지막 덧셈에 이르면 `sum`의 반환값과 사후조건까지 쓸 수 있습니다.

브라우저에서는 미리 저장한 컴파일러 결과를 사용합니다. Sidefang의 Rattle 엔진이 이 결과에서 증명 필드를 찾고 가정의 차이를 계산합니다. 직접 코드를 고쳐서 증명을 다시 검사하려면 아래 Neovim 실습을 따라 해 보세요.

![Neovim의 왼쪽 위 Rattle 구현, 왼쪽 아래 AnTT 답안, 오른쪽 Infoview](workbench.png)

이 그림은 Rattle 저장소의 `vec` 예제를 Neovim으로 열었을 때 화면에 출력된 글자와 색을 그대로 옮긴 것입니다. 47행에는 증명해야 할 조건이 네 가지 있습니다. 이 조건 하나하나를 **목표**(goal)라고 부릅니다. 커서가 가리키는 덧셈에 해당하는 목표는 그중 하나입니다.

## 구조

```mermaid
flowchart TD
  editor["Neovim · .rt와 .antt"] --> ui["Lua · 명령, Infoview, 팝업"]
  ui --> host["TypeScript LSP · 열린 버퍼, 위치 변환, 소스 인덱스"]
  agent["터미널과 에이전트 · 저장한 파일"] --> saved["CLI 또는 MCP"]
  saved --> workspace["공통 분석 · 소스 위치, 증명 목표, 검사 근거"]
  host --> workspace
  workspace --> wasm["Rattle → Wasm · 이름 연결, 영향 탐색, 목표 비교, 편집 허용 판단"]
  wasm --> links["소스에서 추정한 계약과 증명 위치"]
  host -->|명시적 검사| driver["Rattle · Linux 증분 컴파일러 세션"]
  host -->|RattleGoals| trial["Docker · Rattle theorem --trial"]
  host -->|RattleVerify, RattleTry| theorem["새로운 crate 정리 검사"]
  theorem --> outcome["현재 입력의 결과 또는 임시 답안의 결과"]
  trial --> reader["Rattle goal-reader · 목표별 가정 복원"]
  reader --> view
  driver --> facts["타입 오류, 호출 대상, 연산 범위, 매크로 확장"]
  editor -->|독립 antt-project.json| checker["upstream antt lsp"]
  checker --> goals["현재 줄의 목표와 진단"]
  links --> view["Infoview와 정의 이동"]
  facts --> view
  goals --> view
```

Sidefang은 아직 저장하지 않은 코드까지 포함해 Neovim에서 열어 둔 버퍼를 읽습니다. 오른쪽에 열리는 정보 창을 **Infoview**라고 합니다. 아래 표에서 궁금한 내용에 맞는 명령을 골라 보세요.

| 알고 싶은 것 | 먼저 실행할 명령 | 결과를 읽는 법 |
| --- | --- | --- |
| 함수가 요구하는 조건과 보장하는 결과 | `:RattleInfo` | CONTRACT에서 사전조건과 사후조건을 확인하세요. |
| 현재 줄에 대응하는 증명 후보 | `:RattlePeek` | 팝업이 한 번 열립니다. ▶는 소스의 이름을 바탕으로 이 연산에 연결할 수 있는 후보가 하나인 경우에 표시됩니다. |
| 구현과 증명을 나란히 보기 | `:RattleWorkbench` | 구현과 증명 파일을 열고 그 옆에 Infoview를 표시합니다. |
| 구멍을 채울 후보 식의 검사 결과 | `:RattleTry` | 임시 복사본에 후보 식을 넣어 정리를 검사합니다. |
| 지금 증명해야 할 식 | `:RattleGoals` | 컴파일러가 이 줄에서 생성한 목표와 목표별로 사용할 수 있는 가정을 보여 줍니다. |
| 작성한 증명을 적용한 뒤 남은 목표 | `:RattleGoals!` | 작성한 답안까지 넣어 다시 검사한 뒤 이 줄에서 보고된 목표를 보여 줍니다. |
| 증명이나 루프 불변식의 위치 | `:RattleProof`, `:RattleInvariant` | 한 곳이면 바로 이동합니다. 여러 곳이면 목록에서 고르세요. |
| 사전조건이나 불변식을 바꾼 뒤 다시 볼 증명 | `\R` 또는 `:RattleRevisit` | 같은 함수의 답안으로 이어지는 참조 경로를 고르세요. |
| 명세 변경이 영향을 줄 수 있는 범위 | `:RattleImpact`, `:RattleImpact!` | 직접 사용하는 곳과 다른 선언을 거쳐 사용하는 곳을 구분해 볼 수 있습니다. |
| 컴파일러의 설정과 검사 결과 | `:RattleStatus`, `:RattleCheck` | 설정을 확인한 뒤 실제 검사를 실행하세요. |
| 호출되는 메서드 | 함수 이름에서 `:RattleCalls` | function은 직접 호출, impl은 구체적인 구현, trait은 인터페이스의 메서드를 뜻합니다. |
| 매크로를 펼친 결과 | `:RattleExpandMacro` | 함수 본문의 매크로는 함수 이름에서, 항목 매크로는 호출 위치에서 확인하세요. |

## 프로젝트 전체에서 미완성 증명 찾기

AnTT에서는 아직 작성하지 않은 식의 자리에 `?goal` 같은 표시를 남길 수 있습니다. 이 자리를 **구멍**(hole)이라고 합니다. Rattle에서 코드를 빌드하고 검사하는 기본 단위는 **크레이트**(crate)입니다.

1. Rattle 프로젝트에서 `\b` 또는 `:RattleDashboard`를 실행하세요. **Reported hole**은 검사기가 현재 입력에서 보고한 구멍입니다. **Possible hole**은 소스에서 찾은 후보입니다. 함수나 필드를 찾지 못했다면 Sidefang이 연결할 곳을 식별하지 못했다는 뜻입니다. 답안이 선언된 곳에도 구멍이 남아 있을 수 있습니다.
2. 항목을 골라 Enter를 누르면 해당 위치로 이동합니다. 목록에는 최대 500개까지 표시됩니다. 목록을 열어 둔 사이에 입력이 바뀌면 다시 조회하세요. 터미널에서 `sidefang dashboard --crate DIR`을 실행하면 저장한 파일만 읽습니다.
3. AnTT 증명 버퍼에서 `\B` 또는 `:RattleProofDiff`를 실행하세요. 처음에는 디스크에 저장된 파일을, 그다음부터는 직전에 비교한 내용을 현재 버퍼와 대조합니다. 파일을 저장하면 비교 기준이 초기화됩니다.
4. 검사기가 보고한 구멍에서 `:RattleProofDiff known.requires`를 실행하면 후보 식을 넣었을 때의 차이와 검사 근거를 볼 수 있습니다. 원본은 그대로 유지됩니다. 다른 구멍이 남아 있으면 이 후보가 맞는지 판정하기 어려울 수 있습니다.

같은 구멍에서 `:RattleTry`로 시험한 식은 다시 열어 고칠 수 있습니다. `:RattleTry!`로 새 검사를 통과해야 버퍼에 반영됩니다. 크레이트 전체를 검증하려면 진입 파일에서 `:RattleVerify`를 실행하세요.

예를 들어 컴파일러를 설정한 뒤 `rattle/tests/programs/cancel/src/main.rt`를 열어 보세요. 80행의 `take_two`에 커서를 놓고 `\w`를 누르면 호출의 사전조건 `take_two-requires`에 대응하는 답안이 열립니다. `proofs/Callers.antt` 49행입니다. 반면 39행의 덧셈은 행까지만 식별할 수 있습니다.

## 실습 1 · 덧셈에서 증명으로

실습에 나오는 줄 번호는 [Rattle 저장소의 이 버전](https://github.com/anthropics/rattle/tree/3237c1496bb7566637d2bacf51c67d8c984d4e56/rattle/tests/programs/vec/app)을 기준으로 합니다.

```sh
nvim +47 ~/projects/rattle/rattle/tests/programs/vec/app/src/main.rt
```

1. `:RattleInfo`로 오른쪽에 Infoview를 여세요. `Node::sum`의 사전조건은 `specs.sum self.now < 256`, 사후조건은 `result ≡ specs.sum self.now`입니다. 함수는 합계를 `u8`로 반환합니다.
2. 47행의 `total += self.children.at(index).sum()`에서 ▶가 가리키는 `overflow_add-total`을 확인하세요. 이 필드에서 증명할 내용은 덧셈의 결과가 표현 범위 안에 들어간다는 것입니다. 사전조건은 **전체 합**의 상한을 알려 줍니다. 현재 덧셈에 이 조건을 쓰려면 **지금까지의 부분합과 다음 자식의 합**이 전체 합과 어떤 관계인지 알아야 합니다.
3. `:RattlePin`으로 패널을 고정하고 48행의 `index += 1`로 내려가 보세요. 이전 후보가 그대로 보입니다. `:RattlePin`을 다시 실행하면 `overflow_add-index`로 바뀝니다. 같은 덧셈이어도 합계를 계산할 때와 인덱스를 늘릴 때 필요한 근거는 다릅니다.
4. `Ctrl-w l`로 오른쪽 패널에 들어가 원하는 항목에서 Enter를 누르세요. 앞의 두 후보는 각각 `proofs/Nodes.antt` 70행과 71행으로 연결됩니다. 원래 창에서는 `Ctrl-o`로 이전 위치에 돌아갈 수 있습니다. 패널에서 `p`를 누르면 고정하거나 해제하고, `q`를 누르면 닫습니다.
5. `:RattleInvariant`로 `proofs/Invariants.antt`에 있는 루프 조건을 확인하세요. `init`은 루프를 시작할 때, `preserved`는 한 바퀴를 돈 뒤에 필요한 조건입니다. `smaller`는 루프가 끝난다는 사실을 보이는 데 쓰입니다.

이름이 겹치거나 증명 파일이 없으면 링크가 나타나지 않을 수 있습니다. ▶와 설명은 소스에 적힌 이름을 바탕으로 찾은 후보입니다. 실제 검증 결과는 Rattle의 증명 빌드에서 확인하세요.

### 선택 설치 · 컴파일러가 생성한 목표 보기

지금까지 사용한 소스 탐색에는 Docker가 필요하지 않습니다. 컴파일러가 생성한 목표를 직접 보려면 Docker를 시작하고 `docker info`가 정상적으로 실행되는지 확인하세요.

Node.js 20 이상과 Neovim 0.11 이상이 필요합니다. 처음 설치할 때는 `curl`, `zstd`, `tar`와 인터넷 연결도 필요합니다. 위 버전의 Rattle 저장소를 `~/projects/rattle`에 받았다면 **Sidefang 저장소 루트**에서 다음 명령을 실행하세요.

```sh
npm ci --ignore-scripts --include=dev
npm run build
docker pull --platform linux/amd64 debian:bookworm-slim
export SIDEFANG_TOOLCHAIN="$HOME/.local/share/rattle-lsp/toolchains/3237c1496"
bash tools/install-goals.sh "$SIDEFANG_TOOLCHAIN"
export SIDEFANG_WORKSPACE="$HOME/projects/rattle/rattle"
nvim -u "$PWD/nvim.lua" +47 "$SIDEFANG_WORKSPACE/tests/programs/vec/app/src/main.rt"
```

설치 스크립트는 Linux x86-64용 도구 모음의 체크섬을 확인한 뒤 Rattle로 작성한 `goal-reader`와 `field-reader`를 빌드합니다. `SIDEFANG_WORKSPACE`에는 외부 크레이트를 읽어도 되는 신뢰할 수 있는 Bazel 작업 공간을 지정합니다. 이 예제에서는 `app`이 의존하는 `vec`을 그 경로에서 찾습니다. 평소 쓰는 Neovim 설정으로 시작할 때도 두 환경 변수를 설정한 셸에서 실행하세요.

여기까지 설정하면 행별 목표를 볼 수 있습니다. 정확한 연산 범위까지 보려면 [같은 버전의 드라이버](design.md#compiler-session)를 설정하세요. 기존 설치를 업데이트할 때는 호스트를 다시 빌드하고 `tools/install-goals.sh`를 실행해 두 리더도 갱신하세요.

### 구현과 증명을 나란히 두기

1. `src/main.rt` 47행의 `+=`에 커서를 놓고 `\w`를 누르세요. 위쪽에는 구현이, 아래쪽에는 `proofs/Nodes.antt` 70행이, 오른쪽에는 Infoview가 열립니다. 첫 계산에는 시간이 걸릴 수 있습니다.
2. 48행의 `index += 1`로 이동하면 아래쪽 창이 해당 연산의 답안인 71행을 가리킵니다. 47행으로 돌아가 `.sum()`에 커서를 놓으면 재귀 호출의 조건을 읽을 수 있습니다. 한 호출에 답안이 여러 개 연결되어 있으면 `\w`로 새 화면을 열 때 목록에서 고를 수 있습니다.
3. `Ctrl-w j`로 아래쪽 증명 창에 내려가세요. `sum-requires`와 `overflow_add-total` 사이를 오가면 위쪽 창의 커서도 해당 연산으로 이동합니다. 자동 이동은 Sidefang이 짝지어 연 두 파일 사이에서만 동작합니다.
4. `\p`로 현재 패널을 고정하면 자동 이동이 멈춥니다. `\w`를 다시 누르면 Sidefang이 열었던 창을 정리합니다. 기존 창과 고정한 패널, 저장하지 않은 편집 내용은 그대로 남습니다.

연산 위치나 답안을 하나로 좁히지 못하면 자동으로 이동하지 않을 수 있습니다. 이때는 `\g`로 함수의 목표를 확인한 뒤 `\f`로 답안 후보를 찾아보세요.

### 첫 화면에서 읽을 것

47행의 `+=`를 선택하면 함수 이름과 검사 상태 아래에 `overflow_add-total`과 `4 / 4 on line 47`이 보입니다. **4 / 4는 이 줄에 있는 네 가지 목표 중 네 번째**라는 뜻입니다. 증명을 몇 개 완료했는지는 이 숫자로 알 수 없습니다.

- **Crate · no current check**는 현재 입력으로 크레이트 전체 검사를 통과한 기록이 없다는 뜻입니다. `v`나 `:RattleVerify`로 검사에 성공하면 **Crate theorem current**로 바뀝니다. 검사기가 증명을 거부했을 때, 검사를 실행하지 못했을 때, 작업 공간과 분리된 복사본만 검사했을 때도 각각 다른 상태를 표시합니다.
- **Linked field**는 목표의 이름과 일치하는 답안 필드가 하나 있다는 뜻입니다. 내용은 `?goal`처럼 미완성일 수도 있습니다. 바로 아래 미리보기에서 Enter를 누르면 답안으로 이동합니다.
- **Source references**는 답안에 직접 적힌 필드입니다. `known.requires`와 `known.sum.ensures.value`를 찾아보세요. **Assumptions**를 펼치면 이 시점에 쓸 수 있는 가정을 모두 볼 수 있습니다.
- `with_this_child`에는 `helper candidate`라는 표시가 붙습니다. `D`로 직접 참조를 연 뒤 이 이름에서 Space를 누르면 한 단계 더 펼쳐집니다. `sum_from-next`나 `known.loop-index.invariant`에서 Enter를 눌러 선언을 열어 보세요. 이 경로는 소스에서 찾은 후보입니다. 증명 커널이 실제로 사용한 의존성을 확인하려면 별도의 근거가 필요합니다.
- **Check details**에서 Enter를 누르면 실행 상태, 스냅샷 번호, 정확한 열 위치가 보입니다. **Related source**는 소스에서 추론한 링크입니다. 경고와 구멍, 진단은 항상 펼쳐 둡니다. `Typed result · cached or shared`는 이미 얻은 타입 검사 결과를 재사용했다는 뜻입니다. 드라이버가 실제로 실행 중인지 확인하려면 `:RattleStatus`를 사용하세요.
- 패널에서 `v`를 누르면 같은 서버에 연결된 `src/main.rt` 또는 `src/lib.rt`를 통해 크레이트 전체의 정리를 새로 검사합니다. 편집한 뒤 고정된 패널에 `Stale view`가 표시되면 `p`로 고정을 풀어 현재 위치를 다시 따라가세요.

<a id="증명에-쓴-이름이-실제-증명-항에도-남을까"></a>

### 증명에 쓴 이름이 실제 증명 항에도 남을까요?

[같은 버전의 AnTT](https://github.com/anthropics/rattle/blob/3237c1496bb7566637d2bacf51c67d8c984d4e56/antt/README.md#getting-started)를 빌드하세요. Neovim을 시작하기 전에 `antt`를 PATH에 추가하거나 `ANTT_BIN`에 실행 파일의 절대 경로를 지정하세요.

1. 47행의 패널에서 `E`를 누르세요. 현재 편집 내용을 새로 검사하므로 몇 초가 걸립니다.
2. `overflow_add-total`의 `with_this_child`에 `written 1`과 `printed 1`이 표시됩니다. Space로 펼치면 이 보조 정리에서 참조하는 `sum_from-next`로 이동할 수 있습니다.
3. `Nodes.antt` 76행으로 옮겨 보세요. 패널이 `loop-index-preserved`로 바뀌면 다시 `E`를 누르세요. 소스에는 한 번만 쓴 이름이 AnTT가 출력한 증명 항에는 두 번 등장합니다.
4. `D`를 눌러 닫으세요. 소스에 직접 적힌 이름만 빠르게 찾을 때도 `D`를 쓸 수 있습니다.

`printed 0`은 출력한 항에 그 정의가 한 번도 나타나지 않았다는 뜻입니다. 검사가 실패했거나 `known.requires`처럼 하나의 정의에 대응시킬 수 없는 경우에는 횟수를 알 수 없습니다. 출력 횟수만으로 보조 정리가 꼭 필요한지, 전술이 어떤 순서로 실행됐는지 판단할 수는 없습니다. 크레이트 전체를 검사하려면 `v`를 누르세요.

### 선택 실험 · 컴파일러가 목표를 만든 문장으로 돌아가기

패널에서 `D`를 누르면 소스에 적힌 참조를 따라갈 수 있습니다. 위에서 AnTT를 설정했다면 `E`로 AnTT가 출력한 증명 항도 확인할 수 있습니다. `O`는 [별도로 빌드한 실험용 컴파일러](research/compiler-origins.md)가 있어야 동작합니다. 이 컴파일러는 배포 파일에 포함되지 않습니다.

1. `proofs/Nodes.antt` 70행의 `overflow_add-total`에서 `:RattleWorkbench`를 열고 오른쪽 패널에서 `O`를 누르세요. 현재 버퍼를 두 번 검사하므로 시간이 걸립니다.
2. `Compiler origin`에서 컴파일러가 기록한 문장 번호와 목표, 가정을 확인하세요. 같은 이름이 반복되어도 구분할 수 있도록 각 바인더의 번호와 순서를 유지합니다. `Answer route`는 생성기가 선택한 경로입니다. 증명 성공 여부는 `v`로 따로 확인하세요.
3. `Statement span`에서 Enter를 누르면 `src/main.rt` 47행의 덧셈 문장으로 돌아갑니다. `Expansion site`는 매크로 호출 범위이고 `Enclosing span`은 여러 줄을 포함하는 구간입니다. 위치를 확인할 수 없는 경우에는 링크가 표시되지 않습니다. `D`로 닫으세요.

### 실습 1 이어서 · 같은 줄에 있는 네 가지 목표 읽기

1. 47행의 `+=`에 커서를 놓고 `:RattleGoals`를 실행하세요. `Checking line 47…`이 보이면 잠시 기다려 주세요. `Generated goals` 모드에서는 이미 작성한 풀이를 제외하고 해당 함수의 목표를 생성합니다. 루프 불변식처럼 목표를 만드는 데 필요한 입력은 그대로 사용합니다.
2. 먼저 펼쳐진 `overflow_add-total`에서 `⊢` 오른쪽을 읽어 보세요. 여기에 증명해야 할 식이 나옵니다. 아래에는 목표와 관련된 가정만 추렸습니다.

   ```text
   ▾ overflow_add-total
   ⊢ (loop-index.total + sum.result) < (2 ^ 8)
   …
   requires : ⟦specs.sum self.now < 256⟧ where self = args.self
   loop-index-test : { is : loop-index.index < len.result; }
   ```

   `loop-index.total`은 덧셈 직전까지의 누적값이고 `sum.result`는 이번에 방문한 자식 노드의 합입니다. 둘을 더한 값이 256보다 작다는 것을 보여야 합니다.

   `Given`에는 불변식과 종료 척도처럼 증명에 주어진 선언이 나옵니다. `Assumptions`에는 바로 이 시점에 사용할 수 있는 사실이 나옵니다. 전체 합의 상한을 부분합에 적용하려면 `loop-index`의 불변식과 자식의 `sum`이 보장한 결과를 함께 살펴보세요.
3. 같은 줄의 다른 목표도 펼쳐 보세요. `at-requires`는 인덱스가 범위 안에 있는지, `sum-requires`는 재귀 호출의 사전조건이 성립하는지 묻습니다. `sum-smaller`에서는 재귀 호출에 넘기는 대상의 크기가 줄어드는지 확인합니다. 각 호출이 끝나야 그 결과를 사용할 수 있으므로 목표마다 가정이 달라집니다. 아래쪽의 `inferred links`에서 증명 파일로 이동할 후보를 고를 수 있습니다.
4. 48행으로 이동하면 `⊢ (loop-index.index + 1) < (address_space target)`이 보입니다. 인덱스를 1만큼 늘려도 대상 플랫폼의 주소 범위 안에 있어야 한다는 뜻입니다. 50행의 `returns`에서는 이미 루프를 빠져나왔으므로 루프 본문에서 얻은 `sum` 결과가 가정에서 사라집니다.
5. 47행으로 돌아가 `:RattleGoals!`를 실행하세요. `Remaining goals` 모드에서는 작성한 증명도 검사에 포함합니다. `No goals reported`는 이번 검사에서 **이 줄에 보고된 목표가 없다**는 뜻입니다. 프로젝트 전체의 검증 결과는 별도로 확인해야 합니다.

두 모드 모두 창을 닫을 때까지 커서를 따라갑니다. `:RattlePin`으로 패널을 잠시 고정하거나 `:RattleInfo`로 닫으세요. `:RattleInfo`로 다시 열면 소스 탐색만 켜집니다. `Trial failed`가 표시되면 패널의 오류 메시지와 Docker 상태를 확인하세요. 의존 파일을 고쳤다면 저장한 뒤 다시 실행하세요.

### 빠진 답안 한 줄부터 시작하기

1. 다른 편집 내용이 없는 버퍼에서 실습을 시작하세요. `proofs/Nodes.antt` 70행의 `overflow_add-total = …;` 한 줄을 지우고 파일은 저장하지 마세요.
2. `src/main.rt` 47행의 `+=`로 돌아가 `\w`를 누르세요. 컴파일러가 연산을 식별하고 기존 공개 답안 레코드 중 하나를 삽입 대상으로 정할 수 있으면 삽입 위치와 초안이 나타납니다.
3. 첫 번째 선택지인 `Keep unchanged`를 고르면 아무것도 바뀌지 않습니다. 두 번째 선택지를 고르면 레코드 끝에 `overflow_add-total = ?goal;`이 추가됩니다. 기존 답안의 순서는 유지되고 파일은 저장되지 않습니다.
4. 아래쪽 창으로 이동하세요. 커서가 `?goal`에 놓이면 `\G`로 필요한 타입을 확인하세요. 여기서는 구멍이 필드 전체를 대신합니다. 따라서 `λ known.` 뒤의 식만 비워 두었을 때와는 필요한 타입이 다를 수 있습니다.

미리보기를 연 뒤 버퍼 내용이나 커서, LSP 연결, 삽입 대상이 바뀌면 Sidefang이 초안을 폐기합니다. 답안의 위치가 모호하거나 지원하지 않는 형식의 레코드라면 목표만 볼 수 있습니다. 다음 실습을 시작하기 전에 답안을 원래대로 되돌리세요.

### 답안에서 가정과 목표 확인하기

`proofs/Nodes.antt` 70행에서 `overflow_add-total`의 본문에 커서를 놓고 `\g`를 누르세요. 이때 사용할 수 있는 가정은 13개입니다. 65행의 `sum-requires`에는 12개만 있습니다. 재귀 호출 전에는 호출 결과를 담은 `sum`을 아직 사용할 수 없기 때문입니다.

답안을 편집하면서 `known.` 뒤에서 자동 완성 목록을 열어 보세요. Neovim의 기본 완성 키는 삽입 모드에서 `Ctrl-x Ctrl-o`입니다. 70행에서 `known.sum.ensures.`까지 입력하면 `value`가 후보로 나옵니다. 필드에서 `K`를 눌러 타입을 확인하세요. 자동 완성과 커서 도움말(hover)은 이전에 계산해 둔 해당 목표의 가정만 읽습니다. 이 동작만으로 컨테이너를 시작하지는 않습니다.

#### 구멍 하나를 직접 채우기

70행의 `λ known.` 바로 뒤부터 세미콜론 직전까지를 `?goal`로 바꾸세요. 이 실습에서도 파일을 저장할 필요는 없습니다.

```text
overflow_add-total = λ known. ?goal;
```

1. `?goal`에서 `\G`를 누르세요. 검사기가 요구하는 식은 `known.loop-index.total + known.sum.result < 256`입니다. 가정의 이름은 현재 답안의 바인더 `known` 아래에 표시됩니다.
2. `:RattleTry refl`을 실행해 보세요. 이 식으로는 부등식을 증명할 수 없어 검사가 실패합니다. 원래 구멍은 그대로 남습니다.
3. `\T`를 누르고 아래 식을 한 줄로 입력하세요. Sidefang이 임시 복사본의 구멍에 이 식을 넣고 크레이트의 정리를 새로 검사합니다.

   ```text
   omega only (with_this_child known.at-sum-requires, known.requires, known.sum.ensures.value)
   ```

4. 통과한 식을 적용하려면 `:RattleTry!`를 실행하고 같은 식을 입력하세요. 팝업에는 해당 위치의 목표와 교체할 식, 같은 구멍에서 시도한 식이 최대 세 개까지 표시됩니다. 새 검사를 통과해야 현재 버퍼에서 그 구멍만 교체됩니다. [Rattle 엔진](adr/0015-candidate-authorization.md)은 미리보기와 버퍼 수정에 필요한 권한을 구분합니다. 응답이 오기 전에 파일, 커서 또는 LSP 연결이 바뀌면 수정 사항을 적용하지 않습니다. 파일은 직접 저장해야 합니다.
5. 다른 구멍이나 오류가 남아 있으면 제안한 식이 맞아도 전체 검사가 실패할 수 있습니다. 임시 복사본의 검사 결과로 원래 버퍼에 검증 완료 표시를 하지는 않습니다.

#### 사람과 에이전트가 제안한 답 비교하기

`main` 브랜치에서 설치한 플러그인과 서버로 `:RattleReview`를 사용할 수 있습니다. 같은 목표에 대해 두 에이전트가 서로 다른 답을 냈다고 가정해 보겠습니다. 예를 들어 `known.requires`는 함수에 들어올 때의 조건입니다. 반복문에서 지금까지 더한 값과 자식 노드의 반환값을 합쳐도 범위를 넘지 않는지 보이려면, 두 값을 이 조건에 연결하는 근거가 더 필요합니다.

1. 원본에서 70행의 `λ known.` 뒤에 있는 식만 `?target`으로 바꾸세요. 끝의 세미콜론은 남겨 두세요. [후보 두 개가 담긴 JSON](cli.md#compare-proposals-for-one-hole)을 별도 파일로 준비하세요.
2. `?target` 위에서 `\G`를 누르고 검사기가 이 위치의 목표를 보고할 때까지 기다리세요. 증명 창에서 `\U`를 누르고 JSON 파일을 선택하세요. `:RattleReview /경로/proposals.json`으로 열어도 됩니다.
3. `j`와 `k`로 후보를 바꾸며 뺄 부분(`-`)과 넣을 부분(`+`)을 읽어 보세요. 첫 식은 이 위치에서 오류가 났습니다(**Rejected here**). 두 번째 식은 보조 정리와 하위 호출의 사후조건을 함께 써서 임시 검사를 통과합니다(**Temporary pass**). 다른 구멍에서만 오류가 나면 이 후보의 정오를 알 수 없습니다(**Inconclusive**).
4. `q`로 취소하거나, 통과한 후보에서 `a`를 누르고 **Check and apply**를 선택하세요. 다시 검사한 뒤 해당 구멍만 바꿉니다. 검사 도중 소스나 후보 파일을 바꿨다면 화면을 다시 여세요.
5. 아직 디스크의 파일은 그대로입니다. 변경 내용을 검토하고 직접 저장한 뒤 `:RattleVerify`로 크레이트를 검증하세요. 에이전트가 보낸 파일에는 답안만 담깁니다. 검사 결과는 현재 편집기에서 새로 얻습니다.

#### 두 구멍을 오가며 한 식씩 검사하기

이번에는 원본으로 돌아가 70행과 71행의 `λ known.` 뒤에 있는 식만 각각 `?target`과 `?other`로 바꾸세요. 끝의 세미콜론은 남겨 두세요. 파일을 저장할 필요는 없습니다.

1. `?target`에서 `\G`를 누르세요. 패널의 **Hole 1 / 2** 아래에 덧셈의 상한이 표시됩니다.
2. `\n`을 눌러 71행으로 이동하세요. 여기서는 인덱스를 1만큼 늘려도 범위를 벗어나지 않는다는 증명이 필요합니다. `\N`으로 돌아오세요. 패널 안에서는 `]h`와 `[h`를 쓸 수 있습니다.
3. `\L`을 누르면 현재 범위에서 쓸 수 있는 이름이 먼저 나오고 같은 파일에서 앞서 선언한 보조 정리가 이어집니다. `with_this_child _`를 고르면 인자를 직접 넣어 검사할 수 있습니다. 이 목록은 소스에서 찾은 후보이므로 실제 타입은 검사 결과에서 확인하세요.
4. 70행에서 `:RattleTry known.requires`를 실행하세요. **Diagnostic at candidate**는 검사기가 오류를 보고한 위치와 후보 식의 범위가 겹친다는 뜻입니다.
5. 70행의 원래 식을 `\T`로 시험해 보세요. **Only other holes reported**가 나오면 검사기가 다른 구멍만 보고한 것입니다. 이 식을 끝까지 확인했는지는 알 수 없습니다. **Candidate inconclusive**는 보고가 불완전하거나 오류가 현재 식에서 비롯됐는지 판단하기 어려울 때 나옵니다. 이 세 경우에는 `:RattleTry!`를 실행해도 버퍼가 바뀌지 않습니다.

구멍 목록에는 이번 검사에서 실제로 보고된 위치만 나옵니다. 다른 함수나 검사기가 도달하지 못한 식에 구멍이 더 있을 수 있습니다. 내용을 고쳤다면 `\G`로 다시 확인하세요. 이 구분을 정한 실험과 이유는 [ADR 0004](adr/0004-candidate-evidence.md)에 기록했습니다.

**후보 하나만 따로 확인하려면** [실험용 검사기](../research/application/README.md)를 빌드하고 `SIDEFANG_APPLICATION_BUILD`에 그 경로를 지정한 뒤 Neovim을 여세요. 전체 검사를 통과하지 못하면 이 검사기가 같은 입력에서 후보 식을 한 번 더 검사합니다.

예를 들어 71행은 비워 둔 채 70행에 원래 식을 넣어 시험해 보세요. **Checker · this term fits its hole**이 뜹니다. 70행에 필요한 증명은 찾았지만 71행의 증명은 여전히 남아 있습니다.

`:RattleTry rw known.sum.ensures.value ?inner`를 실행해 보세요. **Before**에 원래 목표가 나옵니다. **After ?inner**에는 `known.sum.result`를 `sum known.at.result.now`로 바꾸고 나서 남은 목표가 나옵니다. AnTT 보고서의 `2 ^ 8`과 일반 진단의 `256`은 같은 상한입니다.

이 예제에서 `?inner`만 넣으면 검사기가 안쪽 목표를 따로 보내지 않아 **undecided**로 표시됩니다. 이 추가 정보만으로는 버퍼를 고치거나 검증 완료 표시를 켜지 않습니다. 구체적인 판정 조건은 [ADR 0010](adr/0010-application-evidence.md)에서 확인하세요.

### 같은 답안을 여러 번 고칠 때

[실험용 검사 세션](../research/worker/README.md)을 빌드하고 `SIDEFANG_WORKER_BUILD`에 경로를 지정했다면 다음 순서로 시험해 보세요.

1. `proofs/Nodes.antt`를 원래대로 되돌리세요. 70행만 `overflow_add-total = λ known. ?answer;`로 고친 뒤 `?answer`에서 `\G`를 누르세요. 검사기가 첫 진단을 보낸 뒤 별도 프로세스에서 같은 목표와 가정을 재현합니다. 준비에 수십 초 이상 걸릴 수 있습니다.
2. 같은 줄의 `known`을 `prior`로 바꾸세요. **rechecked in session**과 `prior.loop-index.total + prior.sum.result < 256`이 나타나면 검사기가 수정한 코드를 다시 읽은 것입니다. **reused**는 같은 입력에 대해 앞서 얻은 결과를 다시 보여 준다는 뜻입니다.
3. 초기 버전은 단순한 답안 한 줄의 끝에 구멍이 하나 있는 경우만 처리합니다. [두 번째 버전](adr/0017-grouped-trials.md)은 한 파일에서 조건에 맞는 답안을 최대 여덟 줄까지 함께 검사할 수 있습니다. 그 밖의 줄이나 의존 파일이 바뀌면 일반 검사로 돌아갑니다. 구멍을 모두 채웠다면 `:RattleVerify`로 현재 크레이트 전체를 확인하세요.

### 패널에서 증명 근거 찾기

47행에서 `:RattleGoals`를 다시 실행하고 `Ctrl-w l`로 패널에 들어가세요. 아래 키는 패널 안에서만 동작합니다.

47행의 재귀 호출에 필요한 사전조건과 덧셈에 필요한 범위 조건을 비교해 보겠습니다. 패널에서 `sum-requires`를 펼치고 `d`를 누르면 이 목표가 비교 기준이 됩니다. `]g`나 `[g`로 `overflow_add-total`을 선택하세요. 두 목표는 가정 12개를 공유합니다. 덧셈 쪽에만 나오는 `sum`을 Enter로 펼치면 재귀 호출의 반환값, 사후조건, 값의 범위를 읽을 수 있습니다.

`Common`을 펼치면 두 목표에 공통으로 주어진 항목이 보입니다. `Given`과 `Assumptions`를 따로 비교하며 같은 문자열이 여러 번 나타나면 횟수까지 구분합니다. 이 화면만으로는 증명에 어떤 가정을 실제로 썼는지 알 수 없습니다. `d`를 다시 누르거나 새 목표 응답을 받으면 비교가 끝납니다. `p`를 누르면 비교 화면 전체가 고정됩니다.

| 패널 키 | 47행에서 해 볼 일 |
| --- | --- |
| `t` | 함수의 목표를 소스 순서로 보고 하나를 고르세요. `+sum`은 직전 항목에 없던 이름이 나타났다는 뜻입니다. 50행에서는 루프 안에서만 쓰던 가정이 사라집니다. |
| `D` | 직접 참조를 열고 `with_this_child`에서 Space를 눌러 `known.loop-index.invariant`와 `sum_from-next`를 따라가세요. Enter를 누르면 해당 위치가 열립니다. |
| `r` | `overflow_add-total`을 펼치고 `known.sum.ensures.value`를 고르면 `proofs/Nodes.antt` 70행에서 이 필드를 참조한 곳으로 이동합니다. |
| `K` | `sum-requires`의 `at.result`에 커서를 놓고 실행하면 `at` 레코드 전체를 볼 수 있습니다. |
| `gd` | `specs.sum`에서 실행하면 `specs/Lib.antt`의 `sum : Node → ℕ` 선언을 찾습니다. 같은 이름의 후보가 여러 개라면 목록에서 고르세요. |
| `s`, `S` | `s`는 현재 목표와 같은 단어가 들어 있는 선언을 찾습니다. `S`를 누르고 `with_this_child`를 입력하면 이름이나 서명에 이 문자열이 있는 선언을 찾습니다. |

`S`에서 `type: Node → ℕ`을 입력하면 `specs/Lib.antt`의 `sum`을 찾을 수 있습니다. `conclusion: _ ≡ sum _`을 입력하면 화살표 뒤에 오는 결론의 모양을 비교해 `with_this_child`를 찾습니다. `_`는 임의의 부분식과 일치합니다. `?x ≡ ?x`처럼 같은 이름을 반복하면 양쪽의 구조가 같아야 합니다. 검색은 소스에 적힌 타입의 일부 구문만 분석합니다. 정의를 펼쳐 동등성을 판정하지 않으므로 찾은 보조 정리를 실제로 적용할 수 있는지는 따로 확인해야 합니다.

`t`에서는 목표를 소스의 행 순서로 정렬하고 같은 행 안에서는 컴파일러 출력 순서를 따릅니다. 프로그램의 실행 경로나 증명 완료 순서는 이 목록으로 알 수 없습니다.

`r`은 답안 필드를 하나로 식별할 수 있을 때 소스에 적힌 `known.*`와 이름으로 찾은 보조 정리 후보를 보여 줍니다. 검색 대상은 현재 크레이트의 AnTT 선언입니다. 전술이 내부에서 선택한 근거나 커널의 의존성까지 추적하지는 않습니다.

같은 프로젝트를 두 탭에서 열었다면 한쪽에서 `p`로 이전 결과를 고정해 두고 다른 쪽에서 다시 검사해 보세요. 다음 조회에서 BUILD, 의존성, 컴파일러 또는 논리 모듈 목록(`logic.hashes`)의 변경을 감지하면 기존 검증 표시가 사라집니다. 오래된 패널에는 `Stale view`가 뜹니다. `p`로 고정을 풀고 목표를 다시 조회하세요. 현재 크레이트 전체를 검사하려면 패널에서 `v`를 누르세요.

패널의 `reused`는 여러 요청이 같은 계산을 공유했거나 저장된 결과를 재사용했다는 뜻입니다. 일반 증명 답안만 수정했다면 이미 생성한 목표를 재사용할 수 있습니다. `Invariants`, `Impls`, 명세, 보조 정리, Rattle 소스 또는 입력 의존성이 바뀌면 목표를 다시 계산합니다. `:RattleGoals!`는 변경한 답안을 반영하고 `:RattleVerify`는 항상 새로 검사합니다.

이미 불러온 함수에서 커서를 옮길 때와 답안을 고쳐 새 진단을 기다릴 때는 소요 시간이 다릅니다. [커서 이동 실험](research/check-latency.md)에서는 수십 밀리초가 걸렸습니다. 편집 후에는 의존성을 재사용해도 새 진단을 받기까지 몇 초가 걸릴 수 있습니다. 재현 방법과 남은 작업은 [편집 후 진단 실험](research/incremental-checking.md)과 [#37](https://github.com/Maokami/sidefang/issues/37)에서 확인하세요.

### 단축키와 왼쪽 막대 읽기

명령 이름이 기억나지 않으면 소스 창에서 `\`를 누른 뒤 Space를 누르세요. 목록에서 원하는 동작을 고르면 바로 실행됩니다. `\o`로 패널에 들어가고 Tab으로 돌아올 수 있습니다. 패널 안에서는 접두사 없이 `?`를 눌러 도움말을 여세요. 전체 목록은 [단축키 치트시트](../doc/sidefang.txt)나 `:help sidefang`에서 볼 수 있습니다. 수동으로 설치했다면 저장소 루트에서 `:helptags doc`을 한 번 실행하세요.

기본 접두사는 `\`입니다. 기존에 설정한 단축키는 그대로 유지됩니다. `\?` 또는 `:RattleKeys`로 현재 버퍼에서 쓸 수 있는 키를 확인하세요.

| 키 | 동작 |
| --- | --- |
| `\?`, `\<Space>`, `\o` | 현재 단축키, 실행 메뉴, 패널로 이동 |
| `\i`, `\p`, `\k` | Infoview 열기·닫기, 고정·해제, 팝업 |
| `\U` | 한 구멍에 제안한 여러 답을 비교하고 선택한 답을 다시 검사하기 |
| `\w`, `\T` | 구현·증명 창 열기와 닫기, 구멍에 넣을 식 미리 검사하기 |
| `\n`, `\N`, `\L` | 다음·이전 구멍으로 이동하기, 이름과 보조 정리 후보를 골라 검사하기 |
| `\g`, `\G`, `\v` | 생성된 목표 보기, 풀이 적용 후 남은 목표 보기, 크레이트 전체의 정리 검사하기 |
| `\[`, `\]` | 같은 함수에서 목표가 있는 이전 줄, 다음 줄 |
| `\r`, `\f`, `\l` | 관련 선언, 증명, 루프 불변식 |
| `\a`, `\A` | 직접 영향, 간접 영향까지 확인 |
| `\c`, `\t`, `\m`, `\s` | 타입 검사, 호출 대상, 매크로 전개, 상태 |

소스 창에서 `\]`를 누르면 47행에서 48행으로, 한 번 더 누르면 50행으로 이동합니다. `\[`를 누르면 앞에서 목표가 나타났던 줄로 돌아갑니다. 같은 줄에 목표가 여러 개 있으면 패널 안에서 `]g`와 `[g`로 골라 읽으세요.

47행의 `+=`, `at`, `sum` 사이에서 커서를 옮겨 보세요. 커서가 가리키는 연산의 목표가 먼저 표시됩니다. 타입 검사에서 얻은 연산 위치와 컴파일러가 보고한 목표의 파일, 함수, 행, 이름이 일치하면 해당 범위에 밑줄이 생깁니다.

줄 끝의 `1 generated`는 이 연산에서 생성된 목표가 하나라는 뜻입니다. `none reported with answers`는 답안을 포함해 검사했을 때 이 연산에서 보고된 목표가 없었다는 뜻입니다. 행 번호가 없는 목표와 `by hand`로 표시된 증명 의무도 패널에 남습니다. 행 번호는 임의로 붙이지 않습니다.

같은 연산이 반복돼 구별할 수 없거나 커서가 공백이나 주석에 있으면 특정 연산을 추정하지 않습니다. `Ctrl-w l`로 패널에 들어가 `]g`와 `[g`로 목표를 바꿔 보세요. Enter로 긴 식이나 가정 목록을 펼칠 수 있습니다. 컴파일러가 반례를 제공하면 목표 아래에 표시합니다.

`sum()` 호출 하나에도 사전조건인 `sum-requires`와 재귀 호출에서 크기가 감소해야 한다는 조건인 `sum-smaller`가 따로 있습니다. `\w`로 `sum-smaller`를 고르면 답안 창에서 소스 창으로 돌아와도 같은 목표를 읽을 수 있습니다. 매크로 안의 두 연산이 같은 호출 범위에 겹치면 행만 표시합니다. 예를 들어 `macros/src/main.rt` 44행의 `let_double!`에서는 두 덧셈 중 하나를 임의로 고르지 않습니다.

**Check details**의 `snapshot` 번호는 현재 서버가 읽은 입력 묶음을 식별합니다. 번호가 같은 동안에는 커서를 옮겨도 앞서 통과한 크레이트 정리 검사 결과가 유효합니다. 그래서 새 연산의 목표와 `Crate theorem current`가 함께 보일 수 있습니다. 코드를 수정하면 검증 표시가 사라집니다. 외부에서 의존 파일이나 BUILD 파일을 고쳤다면 다음 검사를 요청할 때 변경을 확인합니다. 서버를 다시 시작하면 번호도 처음부터 새로 매깁니다.

왼쪽 막대는 Neovim 테마의 진단 색을 따릅니다. 경고색은 검사 중인 범위를, 정보색은 목표가 생성된 줄을 가리킵니다. 풀이를 적용해도 목표가 남은 줄에는 오류색이 나타납니다.

`src/main.rt` 또는 `src/lib.rt`에서 `\v`를 누르면 `:RattleVerify`가 정리 파일을 새로 생성하는 데 성공했을 때만 성공색이 나타납니다. 이 표시는 해당 시점의 크레이트 전체에 대한 검사 결과입니다. 외부 의존성의 계약이 성립한다고 가정하며, 계약이 없는 함수 등 컴파일러가 제외한 코드나 최종 실행 파일까지 보증하지는 않습니다.

Neovim 밖에서 파일을 바꿨다면 다시 검사하세요. 신뢰한 작업 공간과 분리된 복사본(`detached snapshot`)에서는 BUILD 설정과 로컬 의존성을 읽지 않습니다. 이 경우에는 성공색도 나타나지 않습니다. 지원하는 BUILD 규칙과 캐시의 동작은 [의존성 안내](trial-dependencies.md)를 참고하세요.

### 에이전트와 같은 위치를 비교하기

Neovim은 버퍼에서 아직 저장하지 않은 내용도 읽습니다. [CLI](cli.md)와 [MCP](mcp.md)는 디스크에 저장된 파일만 읽습니다. 같은 위치에서 서로 다른 결과가 나온다면 먼저 양쪽에서 같은 입력을 보고 있는지 확인하세요. 아래 명령은 컴파일러 도구의 환경 변수를 설정한 셸에서 실행하세요.

```sh
cd ~/projects/sidefang
app="$HOME/projects/rattle/rattle/tests/programs/vec/app"
bin/sidefang context src/main.rt:47:19 --crate "$app"
bin/sidefang locate src/main.rt:47:46 --crate "$app"
```

첫 번째 응답의 `focus`에는 덧셈에 해당하는 목표가 하나 들어 있습니다. 두 번째 응답에는 재귀 호출에 해당하는 목표가 두 개 들어 있습니다. `proofState`가 `generated`라면 컴파일러가 생성한 목표를 읽었다는 뜻입니다. 원래 프로그램의 정리는 따로 검증해야 합니다.

반복해서 검사하려면 [VS Code와 Claude Code 연결 가이드](agent-hosts.md)에 따라 프로젝트마다 MCP 서버를 하나씩 실행하세요. 아래 명령은 설정을 화면에 출력합니다. 기존 설정 파일은 바뀌지 않습니다.

```sh
bin/sidefang mcp-config --client copilot --crate "$SIDEFANG_WORKSPACE/tests/programs/vec/app" --checks
```

1. `sidefang_inventory`로 저장된 답안과 구멍 후보를 찾으세요. `cursor`는 다음 요청에 쓸 위치이고 `revision`은 이 서버가 그때 읽은 입력을 식별하는 값입니다.
2. `sidefang_query`로 목표와 가정을 읽으세요. 구멍 후보가 있다면 `remaining: true`로 실제 검사기의 진단을 확인하세요.
3. `--checks`를 켰다면 `sidefang_try`로 여러 줄짜리 식도 시험할 수 있습니다. `passed`는 임시 복사본이 검사를 통과했다는 뜻입니다. 현재 파일은 그대로 남습니다.
4. 변경 내용을 직접 검토하고 저장하세요. `sidefang_inventory`로 새 `revision`을 받아 `sidefang_verify`를 요청하세요. `stale`이 나오면 입력을 다시 읽고 검사할 위치부터 확인하세요.

에이전트가 별도의 Git 작업 트리에서 작업한다면 그 경로를 지정하세요. MCP 서버에서는 Neovim 버퍼에만 있는 변경 내용을 볼 수 없습니다.

### 증명을 편집하면서 목표 확인하기

1. `proofs/Nodes.antt` 70행에서 `λ known.`과 마지막 세미콜론을 남겨 두고 그 사이의 식을 `?answer`로 바꾸세요. 저장할 필요는 없습니다.
2. `?answer`에 커서를 놓고 `:RattleGoals!`를 실행하거나 `\G`를 누르세요. 패널에 현재 목표와 사용할 수 있는 가정이 표시됩니다. `known`을 `prior`로 바꾸고 잠시 멈추면 목표에 나오는 이름도 바뀝니다.
3. 패널에 `editing`이 보이면 이전 결과는 이미 만료됐습니다. `checking`은 현재 입력을 검사 중이라는 뜻입니다. 마지막으로 입력한 뒤 검사를 요청하기까지 기본 설정에서는 450ms를 기다립니다. 실험용 검사 프로세스가 준비되면 이 대기 시간이 130ms로 줄어듭니다. 첫 검사나 지원 범위를 벗어난 편집에는 몇 초 이상 걸릴 수 있습니다.
4. `\n`과 `\N`으로 다음 구멍과 이전 구멍을 오갈 수 있습니다. 커서를 옮길 때는 현재 입력에 해당하는 검사 결과만 찾습니다. 다른 함수에서 `no current trial`이 뜨면 그 위치에서 `\G`를 누르세요.
5. 구멍 표시가 사라져도 전체 검증은 따로 해야 합니다. 예제를 원래대로 되돌린 뒤 `:RattleVerify`로 현재 크레이트를 검사하세요. 패널을 `p`로 고정하거나 `q`로 닫으면 자동 검사가 멈춥니다. 수동으로만 검사하려면 플러그인을 불러오기 전에 `vim.g.sidefang_live_feedback = false`를 설정하세요.

[Foundation #820의 초안](foundation.md) 형식에 맞춘 보고서가 있다면 원본 `.rt` 파일에서 `:RattleOrigins /path/to/report.json`을 실행하세요. 함수 전체에 관한 목표는 함수 서명이나 목표의 원인이 된 계약에만 연결합니다. 소스 해시가 일치하지 않으면 이동하지 않습니다. `answered`는 답안이 있는지를 나타냅니다. 이 값만으로 검증에 성공했는지는 알 수 없습니다.

## 실습 2 · 명세 변경 전 영향 확인

`specs/Lib.antt`의 `total` 선언에서 `:RattleImpact!`를 실행한 뒤 다음 경로를 골라 보세요.

```text
total → sum → impl Node::sum → overflow_add-total
```

왼쪽부터 순서대로 명세 선언, 이 선언을 사용하는 다른 명세, 계약에서 그 명세를 참조하는 Rattle 함수, 해당 함수의 증명 필드입니다. Sidefang은 Rattle로 구현한 너비 우선 탐색으로 각 선언에 이르는 최단 경로를 하나씩 고릅니다. 명세를 고친 뒤 실패할 수 있는 증명이 이 목록에 모두 나타난다고 보장할 수는 없습니다.

### 전제조건과 루프 불변식에서 거꾸로 찾기

1. `src/main.rt` 41행의 `requires` 안에서 `\R`을 누르세요. 저장하기 전에도 편집 내용을 읽습니다. 이 사전조건을 직접 언급한 `sum-requires`와 `overflow_add-total`이 보입니다.
2. `proofs/Invariants.antt` 28행의 `now.total`에서 같은 명령을 실행하세요. 이번에는 답안이 네 개 나옵니다. `with_this_child → overflow_add-total`을 고르면 `Nodes.antt` 70행이 열립니다. 목록을 보는 사이 입력이 바뀌면 다시 선택하세요.
3. `\w`로 워크벤치를 열어 **Revisit**을 확인하세요. Enter를 누르면 각 단계에서 실제로 참조한 위치로 이동합니다. `with_this_child`가 불변식을 읽는 곳은 56행이고, 덧셈의 답안에서 이 보조 정리를 호출하는 곳은 70행입니다.
4. 패널에서 `E`를 누르면 마지막 단계에 `printed 1`이 붙습니다. 첫 단계의 `known.loop-index.invariant`는 소스에서 읽은 필드이므로 `source only`로 남습니다. `src/main.rt`를 열어 둔 상태에서 `v`로 크레이트 전체를 다시 검사하세요.

같은 함수 안에서 Rattle의 너비 우선 탐색이 찾은 최단 경로를 답안마다 하나씩 보여 줍니다. 다른 크레이트의 참조나 모호한 선언, 암묵적 의존성은 빠질 수 있습니다. 목록이 비어 있어도 변경이 안전한지는 별도로 확인해야 합니다.

## 실습 3 · 컴파일러가 선택한 호출 따라가기

1. [드라이버 설정](design.md#compiler-session)을 마쳤다면 같은 예제에서 `:RattleStatus`와 `:RattleCheck`를 차례로 실행하세요. 첫 요청에서만 컨테이너를 시작합니다.
2. 40행의 함수 이름 `sum`에 커서를 놓고 `:RattleCalls`를 실행하면 `vec::impl-Vec-T::len`, `vec::impl-Vec-T::at`, `app::impl-Node::sum`을 확인할 수 있습니다.
3. 47행의 `at`에서 `K`를 눌러 컴파일러가 선택한 경로를 확인하세요. `:lua vim.lsp.buf.definition()`을 실행하거나 설정해 둔 `gd`를 누르면 외부 크레이트의 `vec/src/lib.rt` 69행이 열립니다.
4. 현재 크레이트에서는 파일을 저장하기 전에도 편집한 내용이 서버로 전송됩니다. 코드를 고치면 이전 컴파일러 결과가 무효가 되므로 `:RattleCheck`를 다시 실행하세요. 다른 크레이트에서 변경한 내용은 저장한 뒤 검사해야 합니다.

검사에 실패했다면 오류 위치에서 `:lua vim.diagnostic.open_float()`로 진단을 읽어 보세요. `configured`는 실행 경로가 설정되었다는 의미입니다. Docker 데몬과 바이너리가 실제로 동작하는지는 `:RattleCheck`로 확인하세요.

결과에 `17 names`처럼 이름 수가 나오면 드라이버가 직접 확인한 선언과 참조를 이용할 수 있습니다. 현재 크레이트에서 선언한 함수의 이름에 커서를 놓고 `:RattleRenamePreview assist`를 실행하세요. 이름이 바뀔 위치를 임시 복사본에서 다시 검사합니다. 증명이나 매크로 때문에 안전하게 추적하기 어려운 경우에는 그 이유를 표시합니다. 미리보기는 버퍼와 디스크의 내용을 바꾸지 않습니다.

## Sidefang 자체의 계약 검사하기

[컴파일러와 드라이버](guide.md#optional-rattle-compiler)를 설정한 뒤 Sidefang 저장소 루트에서 다음 명령을 실행하세요. 이번에 여는 Neovim에서만 Sidefang의 엔진을 검사 대상으로 지정합니다.

```sh
SIDEFANG_WORKSPACE="$PWD/engine" nvim -u "$PWD/nvim.lua" engine/src/main.rt
```

1. `/fn cancel(`로 함수를 찾으세요. `ensures`에서 `:RattleGoals`를 실행하고 `for x in base`로 내려가면 반복을 시작할 때 증명해야 하는 `loop-x-init`이 보입니다.
2. 소스에서 `:RattleInvariant`를 실행한 뒤 `loop-x`를 고르면 `proofs/Invariants.antt`가 열립니다. 이 불변식은 현재 상태에서 남은 항을 처리한 결과가 처음부터 전부 처리한 결과와 같다는 뜻입니다.
3. `:set hidden`을 실행한 뒤 `now.state`를 `now.missing_state`로 바꾸고 저장하지 마세요. `:buffer src/main.rt`로 돌아가 `:RattleVerify`를 실행하면 존재하지 않는 필드가 표시됩니다.
4. `:buffer Invariants.antt`로 돌아가 `u`로 수정을 취소하세요. 소스에서 다시 검사하면 현재 크레이트의 정리 검증을 통과했다는 표시가 생깁니다. 증명을 고치면 이 표시는 사라집니다.

이 검사는 편집 중인 소스를 사용합니다. 실행 중인 편집기가 사용하는 Wasm 엔진은 별도로 다시 빌드해야 바뀝니다. 두 경우의 차이는 [검증 범위 표와 재현 절차](self-hosting.md)에서 확인할 수 있습니다.

## 실습 4 · AnTT 목표 확인

독립 AnTT 프로젝트의 `src/Lib.antt`에서 다음 예제를 여세요.

```text
data Bit : Type 0 where
  off : Bit
  on : Bit

flip : Bit → Bit
flip off = on
flip on = ?goal
```

마지막 줄에서 `:RattleInfo`를 열면 AnTT 검사기가 보낸 `⊢ Bit`가 보입니다. `?goal`을 `off`로 바꾸면 진단이 사라집니다. 그런데 `on`도 같은 타입입니다. 이 목표를 채운 것만으로는 함수가 비트를 반전시킨다는 사실까지 증명할 수 없습니다.

Rattle이 생성한 모듈에 의존하는 증명 파일은 이 독립 AnTT 프로젝트와 검사 환경이 다릅니다.
