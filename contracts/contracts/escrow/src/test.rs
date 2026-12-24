#![cfg(test)]

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Events as _, Ledger as _},
    vec, Address, Env, String,
};

fn create_token_contract<'a>(env: &Env, admin: &Address) -> Address {
    env.register_stellar_asset_contract_v2(admin.clone()).address()
}

struct TestSetup {
    env: Env,
    #[allow(dead_code)]
    contract_id: Address,
    escrow_client: EscrowContractClient<'static>,
    token_address: Address,
    admin: Address,
    pause_authority: Address,
    client: Address,
    freelancer: Address,
    arbiter: Address,
}

fn setup_test() -> TestSetup {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let pause_authority = Address::generate(&env);
    let client = Address::generate(&env);
    let freelancer = Address::generate(&env);
    let arbiter = Address::generate(&env);
    let token_admin = Address::generate(&env);

    let token_address = create_token_contract(&env, &token_admin);
    let token_admin_client = token::StellarAssetClient::new(&env, &token_address);
    token_admin_client.mint(&client, &1000);

    let contract_id = env.register(EscrowContract, ());
    let escrow_client = EscrowContractClient::new(&env, &contract_id);

    TestSetup {
        env,
        contract_id,
        escrow_client,
        token_address,
        admin,
        pause_authority,
        client,
        freelancer,
        arbiter,
    }
}

fn milestone(env: &Env, id: u32, amount: i128) -> Milestone {
    Milestone {
        id,
        deadline: 10_000,
        amount,
        status: MilestoneStatus::Created,
        description: String::from_str(env, "Security milestone"),
        client_approved: false,
        freelancer_approved: false,
    }
}

fn initialize_single_milestone(setup: &TestSetup, amount: i128) {
    initialize_single_milestone_with_deadline(setup, amount, 10_000);
}

fn initialize_single_milestone_with_deadline(setup: &TestSetup, amount: i128, deadline: u64) {
    let milestone = Milestone {
        deadline,
        ..milestone(&setup.env, 1, amount)
    };
    let milestones = vec![&setup.env, milestone];
    setup.escrow_client.initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &milestones,
    );
}

fn fully_approve_single_milestone(setup: &TestSetup) {
    setup.escrow_client.fund();
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.approve(&1);
    setup.escrow_client.freelancer_confirm(&1);
}

macro_rules! assert_paused {
    ($call:expr) => {
        assert!(matches!($call, Err(Ok(Error::Paused))))
    };
}

#[test]
fn test_happy_path() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone_1 = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone 1"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestone_2 = Milestone {
        id: 2,
        deadline: 10_000,
        amount: 200,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone 2"),
        client_approved: false,
        freelancer_approved: false,
    };

    let milestones = vec![&env, milestone_1, milestone_2];

    // Initialize
    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);

    // Verify getters
    assert_eq!(escrow.get_client(), setup.client);
    assert_eq!(escrow.get_freelancer(), setup.freelancer);
    assert_eq!(escrow.get_arbiter(), setup.arbiter);
    assert_eq!(escrow.get_token(), setup.token_address);
    assert_eq!(escrow.is_funded(), false);

    let fetched_milestones = escrow.get_milestones();
    assert_eq!(fetched_milestones.len(), 2);
    assert_eq!(fetched_milestones.get(0).unwrap().status, MilestoneStatus::Created);

    // Fund
    escrow.fund();
    assert_eq!(escrow.is_funded(), true);

    // Check balances
    let token_client = token::Client::new(&env, &setup.token_address);
    assert_eq!(token_client.balance(&setup.client), 700);
    assert_eq!(token_client.balance(&escrow.address), 300);

    let updated_milestones = escrow.get_milestones();
    assert_eq!(updated_milestones.get(0).unwrap().status, MilestoneStatus::Funded);

    // Submit Milestone 1
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Submitted);

    // Approve Milestone 1 by client
    escrow.approve(&1);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Approved);
    assert_eq!(escrow.has_client_approval(&1), true);

    // Release Milestone 1 by client (client-only authorization)
    escrow.release(&1, &setup.client);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Released);

    // Verify token payout and escrow balance tracking
    assert_eq!(token_client.balance(&setup.freelancer), 100);
    assert_eq!(token_client.balance(&escrow.address), 200);
    assert_eq!(escrow.get_escrow_balance(), 200);
}

#[test]
fn test_admin_can_update_token_allowlist() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 100);

    assert!(setup.escrow_client.is_supported_token(&setup.token_address));
    assert_eq!(
        setup.escrow_client.get_supported_tokens().get(0),
        Some(setup.token_address.clone())
    );

    setup.escrow_client.set_supported_token(&setup.token_address, &false);
    assert!(!setup.escrow_client.is_supported_token(&setup.token_address));
    assert_eq!(setup.escrow_client.get_supported_tokens().len(), 0);

    setup.escrow_client.set_supported_token(&setup.token_address, &true);
    assert!(setup.escrow_client.is_supported_token(&setup.token_address));
}

#[test]
fn test_voluntary_refund() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 250,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Project Work"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();

    // Freelancer triggers voluntary refund
    escrow.refund(&1, &setup.freelancer);

    // Verify state updates
    let updated = escrow.get_milestones();
    assert_eq!(updated.get(0).unwrap().status, MilestoneStatus::Refunded);

    let token_client = token::Client::new(&env, &setup.token_address);
    // Client balance is restored (750 + 250 = 1000)
    assert_eq!(token_client.balance(&setup.client), 1000);
    assert_eq!(token_client.balance(&escrow.address), 0);
}

#[test]
fn test_permissionless_state_queries_track_funding_release_and_refund() {
    let setup = setup_test();
    let env = setup.env.clone();
    let milestones = vec![
        &env,
        milestone(&env, 1, 100),
        milestone(&env, 2, 200),
    ];
    setup.escrow_client.initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &milestones,
    );

    let created = setup.escrow_client.get_escrow_state();
    assert_eq!(created.client, setup.client);
    assert_eq!(created.freelancer, setup.freelancer);
    assert_eq!(created.arbiter, setup.arbiter);
    assert_eq!(created.token, setup.token_address);
    assert_eq!(created.allocated_amount, 300);
    assert_eq!(created.released_amount, 0);
    assert_eq!(created.refunded_amount, 0);
    assert_eq!(created.remaining_balance, 0);
    assert_eq!(created.status, EscrowStatus::Created);

    let event_count = env.events().all().filter_by_contract(&setup.contract_id).events().len();
    assert_eq!(setup.escrow_client.get_escrow_state(), created);
    assert_eq!(
        setup.escrow_client.get_milestone_state(&1).remaining_amount,
        100
    );
    assert_eq!(env.events().all().filter_by_contract(&setup.contract_id).events().len(), event_count);

    setup.escrow_client.fund();
    let funded = setup.escrow_client.get_escrow_state();
    assert_eq!(funded.status, EscrowStatus::Funded);
    assert_eq!(funded.remaining_balance, 300);

    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.approve(&1);
    assert_eq!(
        setup.escrow_client.get_escrow_state().status,
        EscrowStatus::Approved
    );
    setup.escrow_client.release(&1, &setup.client);

    let partially_settled = setup.escrow_client.get_escrow_state();
    assert_eq!(partially_settled.status, EscrowStatus::PartiallySettled);
    assert_eq!(partially_settled.released_amount, 100);
    assert_eq!(partially_settled.refunded_amount, 0);
    assert_eq!(partially_settled.remaining_balance, 200);
    assert_eq!(
        setup.escrow_client.get_milestone_state(&1).released_amount,
        100
    );

    setup.escrow_client.refund(&2, &setup.freelancer);
    let completed = setup.escrow_client.get_escrow_state();
    assert_eq!(completed.status, EscrowStatus::Completed);
    assert_eq!(completed.released_amount, 100);
    assert_eq!(completed.refunded_amount, 200);
    assert_eq!(completed.remaining_balance, 0);
    assert_eq!(
        setup.escrow_client.get_milestone_state(&2).refunded_amount,
        200
    );
}

#[test]
fn test_state_query_reports_dispute_resolution_recipient_and_invalid_ids() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.dispute(&1, &setup.client);
    assert_eq!(
        setup.escrow_client.get_escrow_state().status,
        EscrowStatus::Disputed
    );

    setup.escrow_client.resolve_dispute(&1, &false);
    let state = setup.escrow_client.get_escrow_state();
    assert_eq!(state.status, EscrowStatus::Completed);
    assert_eq!(state.released_amount, 0);
    assert_eq!(state.refunded_amount, 150);
    assert_eq!(state.remaining_balance, 0);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #5)")]
fn test_state_query_rejects_nonexistent_milestone() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.get_milestone_state(&99);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #2)")]
fn test_state_query_rejects_uninitialized_escrow() {
    let setup = setup_test();
    setup.escrow_client.get_escrow_state();
}

#[test]
fn test_dispute_and_resolve_to_freelancer() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 400,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "High Value Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    escrow.approve(&1);

    // Client disputes the milestone
    escrow.dispute(&1, &setup.client);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Disputed);

    // Arbiter resolves dispute in freelancer's favor
    escrow.resolve_dispute(&1, &true);

    // Verify freelancer receives funds
    let token_client = token::Client::new(&env, &setup.token_address);
    assert_eq!(token_client.balance(&setup.freelancer), 400);
    assert_eq!(token_client.balance(&setup.client), 600);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Resolved);
    assert_eq!(escrow.get_escrow_state().released_amount, 400);
    assert_eq!(escrow.get_escrow_state().refunded_amount, 0);
}

#[test]
fn test_dispute_and_resolve_to_client() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 400,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "High Value Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);

    // Freelancer disputes milestone (perhaps client won't approve)
    escrow.dispute(&1, &setup.freelancer);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Disputed);

    // Arbiter resolves dispute in client's favor
    escrow.resolve_dispute(&1, &false);

    // Verify client gets refunded
    let token_client = token::Client::new(&env, &setup.token_address);
    assert_eq!(token_client.balance(&setup.client), 1000);
    assert_eq!(token_client.balance(&setup.freelancer), 0);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Resolved);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #1)")]
fn test_double_initialization_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    // Double initialize should trigger AlreadyInitialized error (error code 1)
    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #8)")]
fn test_zero_amount_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 0, // Zero amount
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Invalid Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #7)")]
fn test_unauthorized_release_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    escrow.approve(&1);

    // Freelancer tries to trigger release (unauthorized, only client can do this)
    escrow.release(&1, &setup.freelancer);
}

#[test]
fn test_version() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);

    assert_eq!(escrow.version(), 1);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #9)")]
fn test_release_without_approval_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    // Missing client approval - should fail with InsufficientApprovals (error code 9)
    escrow.release(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_double_client_approval_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    escrow.approve(&1);
    // Once approved, the milestone is no longer in Submitted state.
    escrow.approve(&1);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #10)")]
fn test_double_freelancer_confirmation_fails() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 100,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    escrow.approve(&1);
    escrow.freelancer_confirm(&1);
    // Double confirmation should fail with AlreadyApproved (error code 10)
    escrow.freelancer_confirm(&1);
}

#[test]
fn test_dispute_clears_approvals() {
    let setup = setup_test();
    let escrow = setup.escrow_client;
    let env = setup.env;

    let milestone = Milestone {
        id: 1,
        deadline: 10_000,
        amount: 400,
        status: MilestoneStatus::Created,
        description: String::from_str(&env, "High Value Milestone"),
        client_approved: false,
        freelancer_approved: false,
    };
    let milestones = vec![&env, milestone];

    escrow.initialize(&setup.admin, &setup.pause_authority, &setup.client, &setup.freelancer, &setup.arbiter, &setup.token_address, &milestones);
    escrow.fund();
    escrow.start_milestone(&1);
    escrow.submit_milestone(&1);
    escrow.approve(&1);

    // Verify client approval is set
    assert_eq!(escrow.has_client_approval(&1), true);

    // Client disputes the milestone
    escrow.dispute(&1, &setup.client);
    assert_eq!(escrow.get_milestones().get(0).unwrap().status, MilestoneStatus::Disputed);

    // Verify approvals are cleared
    assert_eq!(escrow.has_client_approval(&1), false);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #7)")]
fn test_unauthorized_refund_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();

    setup.escrow_client.refund(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #7)")]
fn test_unauthorized_dispute_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();

    let stranger = Address::generate(&setup.env);
    setup.escrow_client.dispute(&1, &stranger);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #5)")]
fn test_submit_invalid_milestone_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();

    setup.escrow_client.submit_milestone(&99);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #5)")]
fn test_release_invalid_milestone_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    fully_approve_single_milestone(&setup);

    setup.escrow_client.release(&99, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_double_release_replay_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    fully_approve_single_milestone(&setup);
    setup.escrow_client.release(&1, &setup.client);

    setup.escrow_client.release(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_double_refund_replay_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    setup.escrow_client.refund(&1, &setup.freelancer);

    setup.escrow_client.refund(&1, &setup.freelancer);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_dispute_after_release_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    fully_approve_single_milestone(&setup);
    setup.escrow_client.release(&1, &setup.client);

    setup.escrow_client.dispute(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_refund_after_release_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    fully_approve_single_milestone(&setup);
    setup.escrow_client.release(&1, &setup.client);

    setup.escrow_client.refund(&1, &setup.freelancer);
}

#[test]
fn test_successful_security_events_are_emitted() {
    let setup = setup_test();
    let env = setup.env.clone();

    initialize_single_milestone(&setup, 150);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        2
    );
    setup.escrow_client.fund();
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );

    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );

    setup.escrow_client.approve(&1);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );

    setup.escrow_client.freelancer_confirm(&1);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );

    setup.escrow_client.release(&1, &setup.client);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );
}

// --- Dispute escrow mechanism edge cases (issue #220) ---

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_dispute_without_funding_fails() {
    let setup = setup_test();
    // Milestone is Pending (never funded): a dispute must not bypass escrow funding.
    initialize_single_milestone(&setup, 150);

    setup.escrow_client.dispute(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_dispute_before_submission_fails() {
    let setup = setup_test();
    // Funded but not submitted yet: a dispute must not bypass milestone submission.
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();

    setup.escrow_client.dispute(&1, &setup.client);
}

#[test]
fn test_arbiter_can_raise_dispute() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);

    // The authorized arbitrator is allowed to raise a dispute.
    setup.escrow_client.dispute(&1, &setup.arbiter);

    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Disputed
    );
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_release_blocked_while_disputed() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.approve(&1);
    setup.escrow_client.dispute(&1, &setup.client);

    // Funds are locked while the dispute is open, even for the client.
    setup.escrow_client.release(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_refund_blocked_while_disputed() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.dispute(&1, &setup.freelancer);

    // The freelancer cannot refund out from under an open dispute.
    setup.escrow_client.refund(&1, &setup.freelancer);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_multiple_disputes_rejected() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);

    setup.escrow_client.dispute(&1, &setup.client);
    setup.escrow_client.resolve_dispute(&1, &true);

    // Once resolved, the milestone is terminal: a second dispute is rejected.
    setup.escrow_client.dispute(&1, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #6)")]
fn test_resolve_without_dispute_fails() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);

    setup.escrow_client.resolve_dispute(&1, &true);
}

#[test]
fn test_dispute_events_are_emitted() {
    let setup = setup_test();
    let env = setup.env.clone();

    initialize_single_milestone(&setup, 150);
    setup.escrow_client.fund();
    // #189 state machine: a funded milestone must be started (Funded ->
    // InProgress) before it can be submitted.
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);

    setup.escrow_client.dispute(&1, &setup.client);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );

    setup.escrow_client.resolve_dispute(&1, &true);
    assert_eq!(
        env.events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        1
    );
}

#[test]
fn test_deadline_is_set_and_expiry_locks_funds_until_client_refund() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    let token_client = token::Client::new(&setup.env, &setup.token_address);
    assert_eq!(
        setup
            .env
            .events()
            .all()
            .filter_by_contract(&setup.escrow_client.address)
            .events()
            .len(),
        2
    );
    assert_eq!(setup.escrow_client.get_milestone_deadline(&1), 100);

    setup.escrow_client.fund();
    setup.env.ledger().set_timestamp(101);
    setup.escrow_client.auto_expire(&setup.client, &1);

    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Expired
    );
    assert_eq!(setup.escrow_client.get_escrow_balance(), 150);
    assert_eq!(token_client.balance(&setup.client), 850);
    assert_eq!(token_client.balance(&setup.escrow_client.address), 150);

    setup.escrow_client.refund(&1, &setup.client);
    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Refunded
    );
    assert_eq!(setup.escrow_client.get_escrow_balance(), 0);
    assert_eq!(token_client.balance(&setup.client), 1000);
}

#[test]
fn test_expired_milestone_can_be_extended_only_with_arbiter_approval() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    setup.escrow_client.fund();
    setup.env.ledger().set_timestamp(101);
    setup.escrow_client.auto_expire(&setup.client, &1);

    setup
        .escrow_client
        .request_deadline_extension(&1, &200, &setup.client);
    setup.escrow_client.approve_deadline_extension(&1);

    assert_eq!(setup.escrow_client.get_milestone_deadline(&1), 200);
    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Extended
    );

    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Submitted
    );
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #7)")]
fn test_unauthorized_user_cannot_request_deadline_extension() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);

    let stranger = Address::generate(&setup.env);
    setup
        .escrow_client
        .request_deadline_extension(&1, &200, &stranger);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #13)")]
fn test_deadline_extension_cannot_shorten_deadline() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    setup.escrow_client.fund();

    setup
        .escrow_client
        .request_deadline_extension(&1, &99, &setup.client);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #11)")]
fn test_approval_is_rejected_after_deadline() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    setup.escrow_client.fund();
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.env.ledger().set_timestamp(101);

    setup.escrow_client.approve(&1);
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #11)")]
fn test_release_is_rejected_after_deadline() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    setup.escrow_client.fund();
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.escrow_client.approve(&1);
    setup.env.ledger().set_timestamp(101);

    setup.escrow_client.release(&1, &setup.client);
}

#[test]
fn test_dispute_can_be_raised_after_deadline() {
    let setup = setup_test();
    initialize_single_milestone_with_deadline(&setup, 150, 100);
    setup.escrow_client.fund();
    setup.escrow_client.start_milestone(&1);
    setup.escrow_client.submit_milestone(&1);
    setup.env.ledger().set_timestamp(101);

    setup.escrow_client.dispute(&1, &setup.client);

    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Disputed
    );
    assert_eq!(setup.escrow_client.get_escrow_balance(), 150);
}

#[test]
fn test_simultaneously_expired_milestones_are_independently_refundable() {
    let setup = setup_test();
    let milestones = vec![
        &setup.env,
        Milestone {
            id: 1,
            deadline: 100,
            amount: 100,
            status: MilestoneStatus::Created,
            description: String::from_str(&setup.env, "First"),
            client_approved: false,
            freelancer_approved: false,
        },
        Milestone {
            id: 2,
            deadline: 100,
            amount: 200,
            status: MilestoneStatus::Created,
            description: String::from_str(&setup.env, "Second"),
            client_approved: false,
            freelancer_approved: false,
        },
    ];
    setup.escrow_client.initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &milestones,
    );
    setup.escrow_client.fund();
    setup.env.ledger().set_timestamp(101);

    setup.escrow_client.auto_expire(&setup.client, &1);
    setup.escrow_client.auto_expire(&setup.client, &2);
    assert_eq!(setup.escrow_client.get_escrow_balance(), 300);

    setup.escrow_client.refund(&1, &setup.client);
    setup.escrow_client.refund(&2, &setup.client);
    assert_eq!(setup.escrow_client.get_escrow_balance(), 0);
    assert_eq!(
        setup.escrow_client.get_milestones().get(0).unwrap().status,
        MilestoneStatus::Refunded
    );
    assert_eq!(
        setup.escrow_client.get_milestones().get(1).unwrap().status,
        MilestoneStatus::Refunded
    );
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #13)")]
fn test_initialization_rejects_missing_deadline() {
    let setup = setup_test();
    let milestones = vec![&setup.env, milestone(&setup.env, 1, 100)];
    let invalid = Milestone {
        deadline: 0,
        ..milestones.get(0).unwrap()
    };
    setup.escrow_client.initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &vec![&setup.env, invalid],
    );
}

#[test]
#[should_panic(expected = "HostError: Error(Contract, #15)")]
fn test_duplicate_milestone_ids_are_rejected() {
    let setup = setup_test();
    let milestones = vec![
        &setup.env,
        milestone(&setup.env, 1, 100),
        milestone(&setup.env, 1, 200),
    ];

    setup.escrow_client.initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &milestones,
    );
}

#[test]
fn test_pause_authority_events_queries_and_idempotency() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    let stranger = Address::generate(&setup.env);
    let event_count = setup
        .env
        .events()
        .all()
        .filter_by_contract(&setup.contract_id)
        .events()
        .len();

    assert!(matches!(
        setup.escrow_client.try_pause(&stranger),
        Err(Ok(Error::Unauthorized))
    ));
    assert!(matches!(
        setup.escrow_client.try_pause(&setup.admin),
        Err(Ok(Error::Unauthorized))
    ));
    assert!(!setup.escrow_client.is_paused());

    setup.escrow_client.pause(&setup.pause_authority);
    assert!(setup.escrow_client.is_paused());
    assert_eq!(
        setup
            .env
            .events()
            .all()
            .filter_by_contract(&setup.contract_id)
            .events()
            .len(),
        event_count + 1
    );
    setup.escrow_client.pause(&setup.pause_authority);
    assert_eq!(
        setup
            .env
            .events()
            .all()
            .filter_by_contract(&setup.contract_id)
            .events()
            .len(),
        event_count + 1
    );

    assert_eq!(setup.escrow_client.get_pause_authority(), setup.pause_authority);
    assert_eq!(setup.escrow_client.get_milestone_state(&1).allocated_amount, 150);
    assert_eq!(setup.escrow_client.get_escrow_state().allocated_amount, 150);

    setup.escrow_client.unpause(&setup.pause_authority);
    assert!(!setup.escrow_client.is_paused());
    setup.escrow_client.unpause(&setup.pause_authority);
    assert_eq!(
        setup
            .env
            .events()
            .all()
            .filter_by_contract(&setup.contract_id)
            .events()
            .len(),
        event_count + 2
    );
}

#[test]
fn test_paused_state_blocks_every_escrow_mutation_without_moving_funds() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);
    let milestones = vec![&setup.env, milestone(&setup.env, 2, 50)];
    let token_client = token::Client::new(&setup.env, &setup.token_address);
    setup.escrow_client.pause(&setup.pause_authority);
    let paused_event_count = setup
        .env
        .events()
        .all()
        .filter_by_contract(&setup.contract_id)
        .events()
        .len();

    assert_paused!(setup.escrow_client.try_initialize(
        &setup.admin,
        &setup.pause_authority,
        &setup.client,
        &setup.freelancer,
        &setup.arbiter,
        &setup.token_address,
        &milestones
    ));
    assert_paused!(setup.escrow_client.try_fund());
    assert_paused!(setup.escrow_client.try_start_milestone(&1));
    assert_paused!(setup.escrow_client.try_submit_milestone(&1));
    assert_paused!(setup.escrow_client.try_approve(&1));
    assert_paused!(setup.escrow_client.try_freelancer_confirm(&1));
    assert_paused!(setup.escrow_client.try_release(&1, &setup.client));
    assert_paused!(setup.escrow_client.try_refund(&1, &setup.client));
    assert_paused!(setup.escrow_client.try_dispute(&1, &setup.client));
    assert_paused!(setup.escrow_client.try_resolve_dispute(&1, &true));
    assert_paused!(setup.escrow_client.try_auto_expire(&setup.client, &1));
    assert_paused!(setup.escrow_client.try_request_deadline_extension(
        &1,
        &20_000,
        &setup.client
    ));
    assert_paused!(setup.escrow_client.try_approve_deadline_extension(&1));

    assert_eq!(token_client.balance(&setup.client), 1000);
    assert_eq!(token_client.balance(&setup.contract_id), 0);
    assert_eq!(setup.escrow_client.get_escrow_balance(), 0);
    assert_eq!(
        setup.escrow_client.get_milestone_state(&1).status,
        MilestoneStatus::Created
    );
    assert_eq!(
        setup
            .env
            .events()
            .all()
            .filter_by_contract(&setup.contract_id)
            .events()
            .len(),
        paused_event_count
    );

    setup.escrow_client.unpause(&setup.pause_authority);
    setup.escrow_client.fund();
    assert_eq!(token_client.balance(&setup.client), 850);
    assert_eq!(token_client.balance(&setup.contract_id), 150);
    assert!(matches!(
        setup
            .escrow_client
            .try_release(&1, &setup.pause_authority),
        Err(Ok(Error::Unauthorized))
    ));
    assert!(matches!(
        setup
            .escrow_client
            .try_refund(&1, &setup.pause_authority),
        Err(Ok(Error::Unauthorized))
    ));
    assert!(matches!(
        setup.escrow_client.try_release(&1, &setup.client),
        Err(Ok(Error::InsufficientApprovals))
    ));
    assert_eq!(token_client.balance(&setup.contract_id), 150);
}

#[test]
fn test_legacy_instances_default_unpaused_and_allow_pause_authority_migration() {
    let setup = setup_test();
    initialize_single_milestone(&setup, 150);

    setup.env.as_contract(&setup.contract_id, || {
        setup.env.storage().instance().remove(&DataKey::PauseAuthority);
        setup.env.storage().instance().remove(&DataKey::Paused);
    });

    assert!(!setup.escrow_client.is_paused());
    assert!(matches!(
        setup.escrow_client.try_pause(&setup.pause_authority),
        Err(Ok(Error::NotInitialized))
    ));

    setup
        .escrow_client
        .set_pause_authority(&setup.pause_authority);
    setup.escrow_client.pause(&setup.pause_authority);
    assert!(setup.escrow_client.is_paused());

    let replacement_authority = Address::generate(&setup.env);
    setup
        .escrow_client
        .set_pause_authority(&replacement_authority);
    assert_eq!(
        setup.escrow_client.get_pause_authority(),
        replacement_authority
    );
    assert!(matches!(
        setup.escrow_client.try_unpause(&setup.pause_authority),
        Err(Ok(Error::Unauthorized))
    ));
    setup.escrow_client.unpause(&replacement_authority);
    assert!(!setup.escrow_client.is_paused());
}
