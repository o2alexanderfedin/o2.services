;; A WASI command module that fetches once through the fabric's `o2` namespace, beside
;; `wasi_snapshot_preview1`, and writes the response to stdout - CAP-04, the WASI arm.
;;
;; Owner decision 2026-11-20: a WASI guest that declares reach imports the SAME `o2.fetch` /
;; `o2.fetch_read` pair a native guest does, so `WasiExecutor` runs it by the same
;; trap-and-replay (`../../../core/src/executor/guest-fetch.ts`). No stock toolchain emits
;; this import yet, so the first WASI guest that uses it is this hand-written one.
;;
;; The request is the canonical DAG-CBOR `{url, method, headers, body}` for
;; `https://reach.o2.test/wasi`, with a 16-byte body the guest FILLS BEFORE IT FETCHES:
;;
;;    body 0..7    eight bytes of `random_get`
;;    body 8..15   `clock_time_get(CLOCKID_REALTIME)`, u64 LE
;;
;; That is what makes this fixture a determinism check and not only a plumbing one. The
;; first run unwinds at the fetch; the replay must send byte for byte the request the first
;; run sent, or the task ends `not-replay-stable`. A guest that reads nothing before it
;; fetches would pass under an entropy stream shared across replays, or an unpinned clock;
;; this one cannot, because both reach the request.
;;
;; The 75-byte request sits at address 0 and its body starts at byte 39 (the encoding's key
;; order is url, body, method, headers - length first, then bytewise). The response is read
;; to 1024, then written to fd 1 whole, and the guest exits 0. The response is DAG-CBOR, so
;; stdout decodes to exactly what the session answered.

(module
  (import "wasi_snapshot_preview1" "random_get"
    (func $random_get (param i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "clock_time_get"
    (func $clock_time_get (param i32 i64 i32) (result i32)))
  (import "wasi_snapshot_preview1" "fd_write"
    (func $fd_write (param i32 i32 i32 i32) (result i32)))
  (import "wasi_snapshot_preview1" "proc_exit"
    (func $proc_exit (param i32)))
  (import "o2" "fetch"
    (func $fetch (param i32 i32) (result i32)))
  (import "o2" "fetch_read"
    (func $fetch_read (param i32 i32) (result i32)))

  (memory (export "memory") 1 1)

  ;; {url: 'https://reach.o2.test/wasi', body: h'00 * 16', method: 'GET', headers: {}}
  (data (i32.const 0)
    "\a4\63\75\72\6c\78\1a\68\74\74\70\73\3a\2f\2f\72\65\61\63\68\2e\6f\32\2e\74\65\73\74\2f\77\61\73\69"
    "\64\62\6f\64\79\50"
    "\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00\00"
    "\66\6d\65\74\68\6f\64\63\47\45\54\67\68\65\61\64\65\72\73\a0")

  (global $REQ      i32 (i32.const 0))
  (global $REQ_LEN  i32 (i32.const 75))
  (global $BODY     i32 (i32.const 39))
  (global $IOV      i32 (i32.const 512))
  (global $NOUT     i32 (i32.const 520))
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
