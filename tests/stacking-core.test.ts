import { describe, expect, it } from "vitest";
import { Cl } from "@stacks/transactions";

const accounts = simnet.getAccounts();
const deployer = accounts.get("deployer")!;
const wallet1 = accounts.get("wallet_1")!;
const wallet2 = accounts.get("wallet_2")!;
const wallet3 = accounts.get("wallet_3")!;

// Helper to create a PoX address tuple
const createPoxAddr = () => {
  return Cl.tuple({
    version: Cl.buffer(Uint8Array.from([0x01])),
    hashbytes: Cl.buffer(new Uint8Array(32))
  });
};

describe("Stacking Core Contract", () => {
  
  describe("Basic Stacking", () => {
    
    it("should allow stacking with valid parameters", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000), // 100 STX in microSTX
          createPoxAddr(),
          Cl.uint(2), // 2 cycles
          Cl.uint(1)  // start cycle 1
        ],
        wallet1
      );
      
      expect(result).toBeOk(
        Cl.tuple({
          stacker: Cl.principal(wallet1),
          amount: Cl.uint(100_000_000),
          cycles: Cl.uint(2),
          'start-cycle': Cl.uint(1)
        })
      );
      
      // Verify stacker info
      const stackerInfo = simnet.callReadOnlyFn(
        "stacking-core",
        "get-stacker-info",
        [Cl.principal(wallet1)],
        deployer
      );
      
      expect(stackerInfo.result).toBeSome(
        Cl.tuple({
          'amount-stacked': Cl.uint(100_000_000),
          'start-cycle': Cl.uint(1),
          'lock-period': Cl.uint(2),
          'pox-addr': createPoxAddr(),
          'last-reward-cycle': Cl.uint(1),
          'total-rewards-earned': Cl.uint(0),
          'is-active': Cl.bool(true)
        })
      );
    });

    it("should reject stacking below minimum amount", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(50_000_000), // 50 STX (below minimum of 90)
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(101)); // ERR-INVALID-AMOUNT
    });

    it("should reject stacking with zero cycles", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(0), // Invalid: 0 cycles
          Cl.uint(1)
        ],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(102)); // ERR-INVALID-CYCLES
    });

    it("should reject stacking more than MAX_CYCLES", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(13), // Invalid: more than MAX_CYCLES (12)
          Cl.uint(1)
        ],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(102)); // ERR-INVALID-CYCLES
    });

    it("should prevent double stacking without unstaking", () => {
      // First stack - should succeed
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Second stack - should fail
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(103)); // ERR-ALREADY-STACKED
    });
  });

  describe("Extending Stack", () => {
    
    it("should allow extending stacking period", () => {
      // First stack
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet2
      );
      
      // Extend by 3 cycles
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "extend-stack",
        [Cl.uint(3)],
        wallet2
      );
      
      expect(result).toBeOk(
        Cl.tuple({
          stacker: Cl.principal(wallet2),
          'new-lock-period': Cl.uint(5) // 2 + 3
        })
      );
      
      // Verify new lock period
      const stackerInfo = simnet.callReadOnlyFn(
        "stacking-core",
        "get-stacker-info",
        [Cl.principal(wallet2)],
        deployer
      );
      
      // The actual result shows lock-period is updated to 5
      expect(stackerInfo.result).toBeSome(
        Cl.tuple({
          'amount-stacked': Cl.uint(100_000_000),
          'start-cycle': Cl.uint(1),
          'lock-period': Cl.uint(5), // Updated to 5
          'pox-addr': createPoxAddr(),
          'last-reward-cycle': Cl.uint(1),
          'total-rewards-earned': Cl.uint(0),
          'is-active': Cl.bool(true)
        })
      );
    });

    it("should reject extending beyond MAX_CYCLES", () => {
      // Stack for 10 cycles
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(10),
          Cl.uint(1)
        ],
        wallet3
      );
      
      // Try to extend by 5 (would total 15, exceeds MAX_CYCLES of 12)
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "extend-stack",
        [Cl.uint(5)],
        wallet3
      );
      
      expect(result).toBeErr(Cl.uint(102)); // ERR-INVALID-CYCLES
    });
  });

  describe("Unstaking", () => {
    
    it("should reject unstaking before lock period ends", () => {
      // Stack for 2 cycles
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Try to unstake immediately
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "unstake",
        [],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(105)); // ERR-CYCLE-NOT-COMPLETE
    });

    it("should allow unstaking after lock period completes", () => {
      // Stack for 1 cycle
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(1),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Mine enough blocks to complete 1 cycle (4200 blocks)
      simnet.mineEmptyBlocks(4200);
      
      // Now unstaking should succeed
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "unstake",
        [],
        wallet1
      );
      
      expect(result).toBeOk(
        Cl.tuple({
          stacker: Cl.principal(wallet1),
          'amount-returned': Cl.uint(100_000_000)
        })
      );
      
      // Verify stacker is no longer active
      const stackerInfo = simnet.callReadOnlyFn(
        "stacking-core",
        "get-stacker-info",
        [Cl.principal(wallet1)],
        deployer
      );
      
      // The actual result shows is-active is now false
      expect(stackerInfo.result).toBeSome(
        Cl.tuple({
          'amount-stacked': Cl.uint(100_000_000),
          'start-cycle': Cl.uint(1),
          'lock-period': Cl.uint(1),
          'pox-addr': createPoxAddr(),
          'last-reward-cycle': Cl.uint(1),
          'total-rewards-earned': Cl.uint(0),
          'is-active': Cl.bool(false) // Now false
        })
      );
    });
  });

  describe("Platform Statistics", () => {
    
    it("should track platform stats correctly", () => {
      // Two users stack
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [Cl.uint(100_000_000), createPoxAddr(), Cl.uint(2), Cl.uint(1)],
        wallet1
      );
      
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [Cl.uint(200_000_000), createPoxAddr(), Cl.uint(3), Cl.uint(1)],
        wallet2
      );
      
      // Check platform stats
      const stats = simnet.callReadOnlyFn(
        "stacking-core",
        "get-platform-stats",
        [],
        deployer
      );
      
      // get-platform-stats returns (ok tuple)
      expect(stats.result).toBeOk(
        Cl.tuple({
          'platform-fee': Cl.uint(200),
          'total-stacked': Cl.uint(300_000_000), // 100 + 200 STX
          'total-stackers': Cl.uint(2)
        })
      );
    });

    it("should track cycle info for multiple stackers", () => {
      // Three users stack in cycle 1
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [Cl.uint(100_000_000), createPoxAddr(), Cl.uint(2), Cl.uint(1)],
        wallet1
      );
      
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [Cl.uint(150_000_000), createPoxAddr(), Cl.uint(2), Cl.uint(1)],
        wallet2
      );
      
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [Cl.uint(200_000_000), createPoxAddr(), Cl.uint(2), Cl.uint(1)],
        wallet3
      );
      
      // Check cycle 1 info
      const cycleInfo = simnet.callReadOnlyFn(
        "stacking-core",
        "get-cycle-info",
        [Cl.uint(1)],
        deployer
      );
      
      // get-cycle-info returns (some tuple)
      expect(cycleInfo.result).toBeSome(
        Cl.tuple({
          'reward-pool': Cl.uint(0),
          'total-stacked': Cl.uint(450_000_000), // 100 + 150 + 200
          'total-stackers': Cl.uint(3)
        })
      );
    });
  });

  describe("Rewards", () => {
    
    it("should calculate rewards correctly", () => {
      const rewards = simnet.callReadOnlyFn(
        "stacking-core",
        "calculate-rewards",
        [
          Cl.uint(100_000_000), // 100 STX
          Cl.uint(2)            // 2 cycles
        ],
        deployer
      );
      
      // 100 STX * 0.5% * 2 cycles = 1 STX (1_000_000 microSTX)
      expect(rewards.result).toBeOk(Cl.uint(1_000_000));
    });

    it("should allow claiming rewards after cycle completes", () => {
      // Stack for 2 cycles
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Mine blocks to complete cycle 1 (4200 blocks)
      simnet.mineEmptyBlocks(4200);
      
      // Claim rewards for cycle 1
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "claim-rewards",
        [Cl.uint(1)],
        wallet1
      );
      
      expect(result).toBeOk(
        Cl.tuple({
          stacker: Cl.principal(wallet1),
          cycle: Cl.uint(1),
          rewards: Cl.uint(500_000) // 0.5% of 100 STX
        })
      );
      
      // Verify rewards were recorded
      const stackerInfo = simnet.callReadOnlyFn(
        "stacking-core",
        "get-stacker-info",
        [Cl.principal(wallet1)],
        deployer
      );
      
      // The actual result shows last-reward-cycle and total-rewards-earned are updated
      expect(stackerInfo.result).toBeSome(
        Cl.tuple({
          'amount-stacked': Cl.uint(100_000_000),
          'start-cycle': Cl.uint(1),
          'lock-period': Cl.uint(2),
          'pox-addr': createPoxAddr(),
          'last-reward-cycle': Cl.uint(1), // Updated
          'total-rewards-earned': Cl.uint(500_000), // Updated
          'is-active': Cl.bool(true)
        })
      );
    });

    it("should prevent claiming rewards twice for same cycle", () => {
      // Stack
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Complete cycle
      simnet.mineEmptyBlocks(4200);
      
      // First claim - should succeed
      simnet.callPublicFn(
        "stacking-core",
        "claim-rewards",
        [Cl.uint(1)],
        wallet1
      );
      
      // Second claim - should fail
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "claim-rewards",
        [Cl.uint(1)],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(105)); // ERR-CYCLE-NOT-COMPLETE (can't claim twice)
    });
  });

  describe("Admin Functions", () => {
    
    it("should allow owner to set platform fee", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "set-platform-fee",
        [Cl.uint(300)], // 3%
        deployer
      );
      
      expect(result).toBeOk(Cl.bool(true));
    });

    it("should reject non-owner setting platform fee", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "set-platform-fee",
        [Cl.uint(300)],
        wallet1
      );
      
      expect(result).toBeErr(Cl.uint(100)); // ERR-NOT-AUTHORIZED
    });

    it("should reject platform fee above 10%", () => {
      const { result } = simnet.callPublicFn(
        "stacking-core",
        "set-platform-fee",
        [Cl.uint(1500)], // 15% - too high
        deployer
      );
      
      expect(result).toBeErr(Cl.uint(101)); // ERR-INVALID-AMOUNT
    });
  });

  describe("Read-Only Functions", () => {
    
    it("should return correct minimum stack amount", () => {
      const minAmount = simnet.callReadOnlyFn(
        "stacking-core",
        "get-minimum-stack-amount",
        [],
        deployer
      );
      
      expect(minAmount.result).toBeOk(Cl.uint(90_000_000)); // 90 STX
    });

    it("should check if stacker is active", () => {
      // Stack first
      simnet.callPublicFn(
        "stacking-core",
        "stack-stx",
        [
          Cl.uint(100_000_000),
          createPoxAddr(),
          Cl.uint(2),
          Cl.uint(1)
        ],
        wallet1
      );
      
      // Check active status
      const isActive = simnet.callReadOnlyFn(
        "stacking-core",
        "is-stacker-active",
        [Cl.principal(wallet1)],
        deployer
      );
      
      expect(isActive.result).toBeOk(Cl.bool(true));
    });

    it("should return false for non-stacker", () => {
      const isActive = simnet.callReadOnlyFn(
        "stacking-core",
        "is-stacker-active",
        [Cl.principal(wallet2)],
        deployer
      );
      
      expect(isActive.result).toBeOk(Cl.bool(false));
    });
  });
});