# Nimos
## これは何？
　棒読みちゃんのHTTP形式でのリクエストを代わりに受け取ろうとするもの。とりあえずVOICEVOXで合成している。 

　想定環境は特に無いけどとりあえずmacとか(?)

### Screenshots
![nusuttoChan screenshots at e85d6f9](https://i.imgur.com/34qPo39.png)
開発し始めたばかりのため見た目が大幅に変わる可能性もあります。

## 使い方
　詳しい使い方はそのうちどこかに書くかもしれないけど、とりあえずnode環境無い人いたら以下の動画（YouTube）おすすめかもしれない。

* for macOS or Linux users--> [Node.jsをインストールしよう！ Mac & Linux 編 [Beginner's Series to Node.js 2/26] by  クラウドデベロッパーちゃんねる
](https://youtu.be/ySQoRMeUIE8)
	* WSLとかもこっち
* for Microsoft Windows lovers-->[Node.jsをインストールしよう！ Windows 編 [Beginner's Series to Node.js 3/26] by クラウドデベロッパーちゃんねる](https://youtu.be/06SMdezk8Nc)

Node.js でソースから起動する場合は、Node.js 24 LTS、VOICEVOX ENGINE、音声再生用の mpv を用意してください。mpv は PATH 上に置きます。macOS では Homebrew の標準インストール先も検索します。

```bash
cd main
npm ci #初回のみ
npm run start #そのまま動かす場合
npm run make   #ビルドする場合
```

起動後、棒読みちゃん対応アプリの接続先に `127.0.0.1` と Nimos のトップ画面に表示されたポートを指定します。既定は `50080` で、使用中なら次の空きポートを使います。VOICEVOX ENGINE の既定の接続先は `127.0.0.1:50021` です。外部のエンジンを指定すると読み上げ本文がそのサーバーに送信されます。

待受ポート、話者、音声の設定は Nimos アプリ内の **Settings** で変更できます。待受ポートの変更は次回起動時に反映されます。以前の設定ファイルからは対応する項目を引き継ぎます。カスタム再生コマンドは廃止し、mpv を直接起動するようになりました。

ローカル連携用の HTTP API は `GET /talk`、`GET /clear`、`GET /GetVoiceList` です。従来のブラウザー向け設定更新 API は廃止しました。別サイトのブラウザー画面からのリクエストは拒否します。1回の読み上げ本文は UTF-8 で 4,096 バイトまで、処理中と待機中を合わせて20件までです。満杯のときは HTTP 429 を返します。

`/talk` の `speed` は 50～300、`tone` は 50～200、`volume` は 0～100 の整数で指定できます。`speed=125&tone=100&volume=80` なら速度は1.25倍、音程は標準、音量は80%です。音程は50・100・200をそれぞれVOICEVOXの `pitchScale` の −0.15・0・+0.15 に対応させ、その間を対数で換算します。各項目を省略するか `-1` にすると、保存した設定を使います。

既存のNimos形式も使えます。例えば `speed=1.25` は速度1.25倍、`tone=-0.1` はVOICEVOXのピッチ値、`volume=0.8` は音量80%です。音量だけは整数の `1` と `2` が棒読みちゃんの1%・2%と重なります。従来の1倍・2倍を指定するには `volume=1.0`・`volume=2.0` と書いてください。

動作確認には `npm test` を使用します。デスクトップ画面と設定保存を確認するには、同じディレクトリで `node scripts/smoke-electron.js` を実行してください。スモークテストは一時プロファイルとローカルの模擬エンジンを使います。


## やることリスト
[Projects](https://github.com/orgs/hiyok0/projects/1/views/1)へ移行
