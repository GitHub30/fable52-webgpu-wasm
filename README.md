# WebGPU × WebAssembly 自作 3D ゲームエンジン — 6 言語ベンチマーク

同一仕様の 3D ゲームエンジンを **6 通りの方法** で WebAssembly として実装し、共通の WebGPU ホストで描画・計測して比較するプロジェクトです。
ライブラリ・フレームワークは一切使っていません（Rust は `no_std`・クレートなし、C/C++ は libc/標準ライブラリなし、ホスト側も素の WebGPU API と素の JavaScript のみ）。

**デモ / ブラウザ内ベンチマーク: https://github30.github.io/fable52-webgpu-wasm/**

![screenshot](docs/screenshot.png)

## 6 つの実装

| # | 実装 | ソース | 作り方 | .wasm |
|---|---|---|---|---|
| 1 | Rust | [`engines/rust/engine.rs`](engines/rust/engine.rs) | `rustc` (`no_std`, `-C opt-level=3`) | 5,900 B |
| 2 | C | [`engines/c/engine.c`](engines/c/engine.c) | `clang --target=wasm32 -O3 -nostdlib` | 2,852 B |
| 3 | C++ | [`engines/cpp/engine.cpp`](engines/cpp/engine.cpp) | `clang++ -std=c++20 -O3 -nostdlib` | 2,795 B |
| 4 | アセンブリ言語 | [`engines/asm/engine.wat`](engines/asm/engine.wat) | 手書きの WebAssembly テキスト (WAT) を `wat2wasm` でアセンブル | 1,970 B |
| 5 | もっとも低レベルな言語 = 機械語 | [`engines/machine/engine.hex`](engines/machine/engine.hex) | `.wasm` バイナリそのものを 16 進で手書き。オペコード、LEB128、IEEE-754 定数、セクション長まですべて手でエンコード。ツール ([`tools/hex2bin.mjs`](tools/hex2bin.mjs)) はコメントを外して 16 進 2 桁を 1 バイトにするだけ | 1,991 B |
| 6 | .wasm を直接生成 | [`engines/gen/gen.mjs`](engines/gen/gen.mjs) | 自作ジェネレータ（LEB128 エンコーダ + セクションライタ + 命令マクロ）がバイト列を直接出力。アセンブラもコンパイラも通さない | 2,505 B |

6 本すべてが同じ台本（固定シード・固定入力 900 フレーム）に対して **ビット単位で同一の出力** を返すことを [`tools/verify.mjs`](tools/verify.mjs) で検証しています。

## エンジンの仕様

WebAssembly は WebGPU を直接呼べないため、エンジン本体（シミュレーションと描画データ生成）を各言語の wasm に置き、GPU への受け渡しだけを全実装共通の薄いホスト [`docs/host.js`](docs/host.js) が担当します。言語ごとに違うのは wasm モジュールだけです。

各 wasm がエクスポートするもの:

| export | 内容 |
|---|---|
| `init(n, seed)` | n 個（最大 200,000）のエンティティを内蔵 LCG 乱数で生成 |
| `update(input)` | 固定 1/60 秒の 1 ステップ: プレイヤー操作（旋回・前後・上下、アリーナ内にクランプ）、全エンティティの移動・壁反射・自転、プレイヤーとの当たり判定（接触で回収 → スコア加算・再配置） |
| `render(aspect) -> visible` | ビュー射影行列の計算、全エンティティの視錐台カリング、可視分のインスタンスデータ（回転×スケール 3×3 + 色 + 位置 = 64 バイト）書き出し |
| `uni_ptr / inst_ptr / mesh_ptr / index_ptr / score` | ユニフォーム・インスタンスバッファ・立方体メッシュ（wasm 内のデータ）へのポインタ、スコア |

- 三角関数・平方根は使いません。回転は単位複素数を固定ステップで乗算し、一次近似で再正規化します（libm 不要、全実装でビット一致させるため）。
- ホストは毎フレーム `render()` → `writeBuffer` 2 回 → インスタンス描画 1 ドローコール。フラットシェーディングの法線はフラグメントシェーダの微分から求めます。

## ベンチマーク結果

エンティティ 200,000 個、1 フレームあたりの CPU 時間（ms、中央値）。計測環境: クラウドコンテナ（x86-64 4 vCPU、Linux）。

### Chromium 158 (headless, V8)

| 実装 | update | render | 合計 | 相対 |
|---|---:|---:|---:|---:|
| Rust | 0.911 | 2.190 | 3.101 | 1.51× |
| C | 0.929 | 2.183 | 3.113 | 1.51× |
| C++ | 0.920 | 2.186 | 3.102 | 1.51× |
| アセンブリ (WAT) | 0.907 | 2.119 | 3.026 | 1.47× |
| 機械語 (hex) | 0.910 | 2.152 | 3.072 | 1.49× |
| **.wasm 直接生成** | 0.905 | **1.151** | **2.056** | **1.00×** |

### Node.js 22 (V8)

| 実装 | update | render | 合計 | 相対 |
|---|---:|---:|---:|---:|
| Rust | 1.043 | 2.173 | 3.216 | 1.51× |
| C | 1.039 | 2.598 | 3.659 | 1.72× |
| C++ | 0.895 | 2.311 | 3.320 | 1.56× |
| アセンブリ (WAT) | 1.081 | 2.220 | 3.241 | 1.52× |
| 機械語 (hex) | 1.226 | 2.220 | 3.659 | 1.72× |
| **.wasm 直接生成** | 0.852 | **1.216** | **2.133** | **1.00×** |

生データ: [`results/`](results/)。Node 側は実行ごとに ±10% 程度ぶれます（共有 vCPU）。

### 考察

- **update はどの実装でもほぼ同じ**（約 0.9 ms）。200,000 × 64 バイト = 12.8 MB を毎ステップ読み書きするためメモリ帯域が支配的で、言語やコード形状の差が出ません。
- **Rust / C / C++ / 手書き WAT / 手書き機械語は誤差の範囲で横並び**。最適化コンパイラ（LLVM）の出力と、素直に手で書いた wasm は、V8 の最適化 JIT を通ると同じ速度になります。「低レベルに手で書けば速い」わけではありません。
- **「.wasm 直接生成」だけ render が約 1.9 倍速い** のは言語の差ではなく **コード形状の差** です。ジェネレータは 3 つの視錐台判定を `i32.and` で結合して分岐を 1 回にしています。可視率が約 2 割でランダムなため、判定ごとに早期脱出する他の実装は分岐予測ミスで損をしています。裏取りとして C 版のカリングを `&&` 相当の早期 `continue` から `&` 結合に書き換えると、Node 上で render が 2.70 ms → 1.69 ms に縮みました（コミットしている C 版は素直な書き方のままです）。
- **SIMD128 の自動ベクトル化は効きませんでした**。参考リポジトリにならって C と Rust を `-msimd128` / `+simd128` でビルドして試しましたが、合計 3.67 ms / 3.32 ms と変化なし（ストアの束ね程度にしか使われない）。64 バイト AoS + 分岐ありのループは自動では 4 並列化されないため、効かせるには SoA 配置で手書きする必要があります。そのためコミットしているビルドはスカラーのままです。
- **サイズは手書きが最小**（WAT 1,970 B、機械語 1,991 B）。Rust が大きいのはスライス境界チェックの panic 経路が残るためです。
- **実描画（GPU 込み）の fps はこの環境では比較になりません**。コンテナに GPU がなくソフトウェアラスタライザ (SwiftShader) で 1 フレーム約 450 ms かかり、全実装 2.0〜2.5 fps で GPU 律速でした。実 GPU での比較は上記デモページの「ベンチマーク開始」で各自の環境で計測できます（update / render の CPU 時間、GPU 完了待ちの実描画 fps、出力ハッシュの一致確認）。

### 検証できたこと / できていないこと

- 検証済み: 6 実装の出力ビット一致、ヘッドレス Chromium + WebGPU (SwiftShader) でのオフスクリーン描画（上のスクリーンショット）、ページ内ベンチマークの実行。
- 未検証: 実 GPU・実ディスプレイでのキャンバス表示。このコンテナのヘッドレス Chromium では WebGPU のキャンバス表示（スワップチェーン）自体が GPU プロセスごと落ちるため、描画確認とブラウザ計測は `?offscreen`（テクスチャへ描画）で行いました。

## ベンチマーク結果の自動保存 (Cloudflare)

デモページでベンチマークが終わると、結果は自動的に Cloudflare Workers + D1 に保存されます。

- 保存 API: [`cloudflare/worker.js`](cloudflare/worker.js)（ライブラリなし）、スキーマ: [`cloudflare/schema.sql`](cloudflare/schema.sql)
- 保存内容: エンジンごとの update / render / 合計 / 実描画 fps / wasm のインスタンス化時間 / 出力ハッシュに加え、User-Agent、機種名・OS とそのバージョン・CPU アーキテクチャ（UA Client Hints、対応ブラウザのみ）、ブラウザ名とバージョン、GPU 名（WebGPU アダプタ情報と WebGL のアンマスク名）、コア数、メモリ量、画面・描画解像度、DPR、向き、フルスクリーン状態、Wasm SIMD 対応、言語、タイムゾーン、国。IP アドレスは保存しません
- 計測中は Fullscreen API + Screen Orientation API で自動的に横画面フルスクリーンに切り替え、終了後に戻します（非対応ブラウザではそのまま計測。`?nofullscreen` で無効化）
- 閲覧: [`/api/runs`](https://fable52-webgpu-wasm-bench.6u.workers.dev/api/runs)（直近の計測）、`/api/runs/:id`（端末情報の全項目つき）、[`/api/summary`](https://fable52-webgpu-wasm-bench.6u.workers.dev/api/summary)（エンジン別平均）、`/api/health`。ページ下部の「みんなの計測結果」にも直近 20 件を表示します
- 計測・保存の構成は [threejs-vs-no-threejs](https://github.com/GitHub30/threejs-vs-no-threejs) を参考にしています
- 送信元は公開ページと localhost のみ許可。URL に `?nosave` を付けると送信しません
- デプロイ: 環境変数に Cloudflare の認証情報を入れて `./cloudflare/deploy.sh`（curl で API を直接叩きます。認証情報はリポジトリに含めません）

## ビルドと実行

```bash
./build.sh                      # 6 本をビルドして docs/wasm/ へ出力し、ビット一致を検証
node tools/serve.mjs 8080       # http://localhost:8080/ でデモを開く
node tools/bench-node.mjs       # Node 上の CPU ベンチマーク
node tools/bench-browser.mjs    # ヘッドレス Chromium でページ内ベンチマーク (要 Playwright、開発用ツール)
```

必要なもの: `clang` + `wasm-ld`、`rustc`（`wasm32-unknown-unknown` ターゲット）、`wat2wasm` (wabt)、Node.js。

操作: `W`/`S` 前進・後退、`A`/`D` 旋回、`Space`/`Shift` 上昇・下降。キューブに触れると回収してスコアになります。

## 構成

```
engines/   6 つのエンジン実装（上の表）
docs/      GitHub Pages で配信するサイト: index.html, main.js, host.js (WebGPU), bench.js, wasm/*.wasm
cloudflare/ 計測結果を保存する Worker + D1 スキーマ + デプロイスクリプト
tools/     verify (ビット一致検証), bench-node, bench-browser, hex2bin, serve
results/   計測結果の JSON
```
