;; A WASI command module that fetches once through the fabric's `o2` namespace, beside
;; `wasi_snapshot_preview1`, and writes the response to stdout - CAP-04, the WASI arm.
;;
;; Owner decision 2026-11-20: a WASI guest that declares reach imports the SAME `o2.fetch` /
;; `o2.fetch_read` pair a native guest does, so `WasiExecutor` runs it by the same
;; trap-and-replay (`../../../core/src/executor/guest-fetch.ts`). No stock toolchain emits
;; this import yet, so the first WASI guest that uses it is this hand-written one.
;;
;; The request is the canonical DAG-CBOR `{url, method, headers, body}` for
;; `https://reach.o2.test/wasi`, with a 17-byte body the guest FILLS BEFORE IT FETCHES:
;;
;;    body 0..7    eight bytes of `random_get`
;;    body 8..15   `clock_time_get(CLOCKID_REALTIME)`, u64 LE
;;    body 16      the first byte of stdin
;;
;; and it writes the first byte of its output, `0x81` (a one-element DAG-CBOR array), to
;; stdout before it fetches too.
;;
;; That is what makes this fixture a determinism check and not only a plumbing one. The
;; first run unwinds at the fetch, half done; the replay must send byte for byte the request
;; the first run sent, or the task ends `not-replay-stable`, and must start from an empty
;; stdout. A guest that touched nothing before it fetched would pass under an entropy stream,
;; a stdin cursor or a stdout sink carried from one run into the next, or under a clock that
;; moved; this one cannot, because each of the four reaches the request or the output.
;;
;; The 76-byte request sits at address 0 and its body starts at byte 39 (the encoding's key
;; order is url, body, method, headers - length first, then bytewise). The response is read
;; to 1024 and written to fd 1 after the `0x81`, and the guest exits 0. The response is
;; DAG-CBOR, so stdout decodes to `[response]`.

(module
  (import "wasi_snapshot_preview1" "random_get"
    (func $random_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "clock_time_get"
    (func $clock_time_get (param i32 i64 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_read"
    (func $fd_read (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_write"
    (func $fd_write (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "proc_exit"
    (func $proc_exit (param i32)))
  (import "o2" "fetch"
    (func $fetch (param i32 i32) (result i32)))
  (import "o2" "fetch_read"
    (func $fetch_read (param i32 i32) (result i32)))

  (memory (export "memory") 1 1)

  ;; {url: 'https://reach.o2.test/wasi', body: h'00 * 17', method: 'GET', headers: {}}
  (data (i32.const 0)
    "\a4\63\75\72\6c\78\1a\68\74\74\70\73\3a\2f\2f\72\65\61\63\68\2e\6f\32\2e\74\65\73\74\2f\77\61\73\69"
    "\64\62\6f\64\79\51"
    "\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00"
    "\66\6d\65\74\68\6f\64\63\47\45\54\67\68\65\61\64\65\72\73\a0")
  ;; The output's first byte, the array header, written before the fetch.
  (data (i32.const 1023) "\81")

  (global $REQ      i32 (i32.const 0))
  (global $REQ_LEN  i32 (i32.const 76))
  (global $BODY     i32 (i32.const 39))
  (global $IOV      i32 (i32.const 512))
  (global $NOUT     i32 (i32.const 520))
  (global $HEAD     i32 (i32.const 1023))
  (global $RESP     i32 (i32.const 1024))
  (global $RESP_CAP i32 (i32.const 64512))

  (func (export "_start")
    (local $len i32)
    (local $n i32)

    (if (call $random_get (global.get $BODY) (i32.const 8))
      (then (call $proc_exit (i32.const 70)) (unreachable)))
    (if (call $clock_time_get (i32.const 0) (i64.const 0)
          (i32.add (global.get $BODY) (i32.const 8)))
      (then (call $proc_exit (i32.const 71)) (unreachable)))

    ;; One byte of stdin into body[16].
    (i32.store (global.get $IOV) (i32.add (global.get $BODY) (i32.const 16)))
    (i32.store offset=4 (global.get $IOV) (i32.const 1))
    (if (call $fd_read (i32.const 0) (global.get $IOV) (i32.const 1) (global.get $NOUT))
      (then (call $proc_exit (i32.const 74)) (unreachable)))
    (if (i32.ne (i32.load (global.get $NOUT)) (i32.const 1))
      (then (call $proc_exit (i32.const 75)) (unreachable)))

    ;; The array header to stdout, before the fetch.
    (i32.store (global.get $IOV) (global.get $HEAD))
    (i32.store offset=4 (global.get $IOV) (i32.const 1))
    (if (call $fd_write (i32.const 1) (global.get $IOV) (i32.const 1) (global.get $NOUT))
      (then (call $proc_exit (i32.const 76)) (unreachable)))
    (if (i32.ne (i32.load (global.get $NOUT)) (i32.const 1))
      (then (call $proc_exit (i32.const 77)) (unreachable)))

    ;; The first run never returns from here: the host unwinds it and replays.
    (drop (call $fetch (global.get $REQ) (global.get $REQ_LEN)))
    (local.set $len (call $fetch_read (global.get $RESP) (global.get $RESP_CAP)))

    (local.set $n (i32.const 0))
    (block $write_done
      (loop $write
        (br_if $write_done (i32.ge_u (local.get $n) (local.get $len)))
        (i32.store (global.get $IOV) (i32.add (global.get $RESP) (local.get $n)))
        (i32.store offset=4 (global.get $IOV) (i32.sub (local.get $len) (local.get $n)))
        (if (call $fd_write (i32.const 1) (global.get $IOV) (i32.const 1) (global.get $NOUT))
          (then (call $proc_exit (i32.const 72)) (unreachable)))
        (if (i32.eqz (i32.load (global.get $NOUT)))
          (then (call $proc_exit (i32.const 73)) (unreachable)))
        (local.set $n (i32.add (local.get $n) (i32.load (global.get $NOUT))))
        (br $write)))

    (call $proc_exit (i32.const 0))
    (unreachable))
)
