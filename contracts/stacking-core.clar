;; stacking-core.clar
;; Core stacking functionality and PoX wrapper

;; Constants
(define-constant CONTRACT-OWNER tx-sender)
(define-constant ERR-NOT-AUTHORIZED (err u100))
(define-constant ERR-INVALID-AMOUNT (err u101))
(define-constant ERR-INVALID-CYCLES (err u102))
(define-constant ERR-ALREADY-STACKED (err u103))
(define-constant ERR-NOT-STACKED (err u104))
(define-constant ERR-CYCLE-NOT-COMPLETE (err u105))
(define-constant MIN-STACK-AMOUNT u90000000) ;; 90 STX minimum (in microSTX)
(define-constant MAX-CYCLES u12)

;; Data Variables
(define-data-var platform-fee-percentage uint u200) ;; 2% = 200 basis points
(define-data-var total-stacked uint u0)
(define-data-var total-stackers uint u0)

;; Data Maps
(define-map stacker-info
  principal
  {
    amount-stacked: uint,
    start-cycle: uint,
    lock-period: uint,
    pox-addr: (tuple (version (buff 1)) (hashbytes (buff 32))),
    last-reward-cycle: uint,
    total-rewards-earned: uint,
    is-active: bool
  }
)

(define-map cycle-info
  uint ;; cycle number
  {
    total-stacked: uint,
    total-stackers: uint,
    reward-pool: uint
  }
)

(define-map user-stack-history
  {user: principal, cycle: uint}
  {
    amount: uint,
    claimed: bool
  }
)

;; Read-only functions

(define-read-only (get-stacker-info (stacker principal))
  (map-get? stacker-info stacker)
)

(define-read-only (get-cycle-info (cycle uint))
  (map-get? cycle-info cycle)
)

(define-read-only (get-user-history (user principal) (cycle uint))
  (map-get? user-stack-history {user: user, cycle: cycle})
)

(define-read-only (get-platform-stats)
  (ok {
    total-stacked: (var-get total-stacked),
    total-stackers: (var-get total-stackers),
    platform-fee: (var-get platform-fee-percentage)
  })
)

(define-read-only (get-current-cycle)
  ;; In production, this would call PoX contract
  ;; For testing, we'll return burn-block-height divided by cycle length
  (ok (/ burn-block-height u2100))
)

(define-read-only (is-stacker-active (stacker principal))
  (match (map-get? stacker-info stacker)
    info (ok (get is-active info))
    (ok false)
  )
)

(define-read-only (calculate-rewards (amount uint) (cycles uint))
  ;; Simplified reward calculation: 0.5% per cycle as example
  ;; In production, this would be based on actual BTC rewards
  (let
    (
      (base-reward (/ (* amount u5) u1000)) ;; 0.5% per cycle
      (total-reward (* base-reward cycles))
    )
    (ok total-reward)
  )
)

(define-read-only (get-minimum-stack-amount)
  (ok MIN-STACK-AMOUNT)
)

;; Public functions

(define-public (stack-stx 
  (amount-ustx uint)
  (pox-addr (tuple (version (buff 1)) (hashbytes (buff 32))))
  (lock-period uint)
  (start-cycle uint)
)
  (let
    (
      (stacker tx-sender)
      (current-cycle (unwrap! (get-current-cycle) ERR-INVALID-CYCLES))
    )
    ;; Validations
    (asserts! (>= amount-ustx MIN-STACK-AMOUNT) ERR-INVALID-AMOUNT)
    (asserts! (and (> lock-period u0) (<= lock-period MAX-CYCLES)) ERR-INVALID-CYCLES)
    (asserts! (>= start-cycle current-cycle) ERR-INVALID-CYCLES)
    (asserts! (is-none (map-get? stacker-info stacker)) ERR-ALREADY-STACKED)

    ;; Transfer STX to contract
    (try! (stx-transfer? amount-ustx stacker (as-contract tx-sender)))

    ;; Update stacker info
    (map-set stacker-info stacker {
      amount-stacked: amount-ustx,
      start-cycle: start-cycle,
      lock-period: lock-period,
      pox-addr: pox-addr,
      last-reward-cycle: start-cycle,
      total-rewards-earned: u0,
      is-active: true
    })

    ;; Record history
    (map-set user-stack-history 
      {user: stacker, cycle: start-cycle}
      {amount: amount-ustx, claimed: false}
    )

    ;; Update cycle info
    (update-cycle-stats start-cycle amount-ustx)

    ;; Update global stats
    (var-set total-stacked (+ (var-get total-stacked) amount-ustx))
    (var-set total-stackers (+ (var-get total-stackers) u1))

    (ok {
      stacker: stacker,
      amount: amount-ustx,
      cycles: lock-period,
      start-cycle: start-cycle
    })
  )
)

(define-public (extend-stack (additional-cycles uint))
  (let
    (
      (stacker tx-sender)
      (info (unwrap! (map-get? stacker-info stacker) ERR-NOT-STACKED))
      (current-lock-period (get lock-period info))
      (new-lock-period (+ current-lock-period additional-cycles))
    )
    ;; Validations
    (asserts! (get is-active info) ERR-NOT-STACKED)
    (asserts! (<= new-lock-period MAX-CYCLES) ERR-INVALID-CYCLES)

    ;; Update lock period
    (map-set stacker-info stacker
      (merge info {lock-period: new-lock-period})
    )

    (ok {
      stacker: stacker,
      new-lock-period: new-lock-period
    })
  )
)

(define-public (unstake)
  (let
    (
      (stacker tx-sender)
      (info (unwrap! (map-get? stacker-info stacker) ERR-NOT-STACKED))
      (current-cycle (unwrap! (get-current-cycle) ERR-INVALID-CYCLES))
      (end-cycle (+ (get start-cycle info) (get lock-period info)))
      (amount (get amount-stacked info))
    )
    ;; Validations
    (asserts! (get is-active info) ERR-NOT-STACKED)
    (asserts! (>= current-cycle end-cycle) ERR-CYCLE-NOT-COMPLETE)

    ;; Return STX to user
    (try! (as-contract (stx-transfer? amount tx-sender stacker)))

    ;; Update stacker info
    (map-set stacker-info stacker
      (merge info {is-active: false})
    )

    ;; Update global stats
    (var-set total-stacked (- (var-get total-stacked) amount))

    (ok {
      stacker: stacker,
      amount-returned: amount
    })
  )
)

(define-public (claim-rewards (cycle uint))
  (let
    (
      (stacker tx-sender)
      (info (unwrap! (map-get? stacker-info stacker) ERR-NOT-STACKED))
      (history (unwrap! (map-get? user-stack-history {user: stacker, cycle: cycle}) ERR-NOT-STACKED))
      (current-cycle (unwrap! (get-current-cycle) ERR-INVALID-CYCLES))
      (amount (get amount history))
      (rewards (unwrap! (calculate-rewards amount u1) ERR-INVALID-AMOUNT))
    )
    ;; Validations
    (asserts! (not (get claimed history)) ERR-CYCLE-NOT-COMPLETE)
    (asserts! (> current-cycle cycle) ERR-CYCLE-NOT-COMPLETE)

    ;; Mark as claimed
    (map-set user-stack-history 
      {user: stacker, cycle: cycle}
      (merge history {claimed: true})
    )

    ;; Update total rewards
    (map-set stacker-info stacker
      (merge info {
        total-rewards-earned: (+ (get total-rewards-earned info) rewards),
        last-reward-cycle: cycle
      })
    )

    (ok {
      stacker: stacker,
      cycle: cycle,
      rewards: rewards
    })
  )
)

;; Private functions

(define-private (update-cycle-stats (cycle uint) (amount uint))
  (match (map-get? cycle-info cycle)
    existing-info
      (map-set cycle-info cycle {
        total-stacked: (+ (get total-stacked existing-info) amount),
        total-stackers: (+ (get total-stackers existing-info) u1),
        reward-pool: (get reward-pool existing-info)
      })
    (map-set cycle-info cycle {
      total-stacked: amount,
      total-stackers: u1,
      reward-pool: u0
    })
  )
)

;; Admin functions

(define-public (set-platform-fee (new-fee uint))
  (begin
    (asserts! (is-eq tx-sender CONTRACT-OWNER) ERR-NOT-AUTHORIZED)
    (asserts! (<= new-fee u1000) ERR-INVALID-AMOUNT) ;; Max 10%
    (var-set platform-fee-percentage new-fee)
    (ok true)
  )
)

(define-public (emergency-pause)
  (begin
    (asserts! (is-eq tx-sender CONTRACT-OWNER) ERR-NOT-AUTHORIZED)
    ;; In production, add pause functionality
    (ok true)
  )
)