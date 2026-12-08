#![allow(
    clippy::collapsible_if,
    clippy::too_many_arguments,
    clippy::vec_init_then_push,
    clippy::unnecessary_cast
)]
//! Heddle test harness: runs the guard program in LiteSVM against real protocol binaries.
pub mod evidence;
pub mod jupiter;
pub mod programs;
pub mod sandbox;
pub mod scenarios;
pub mod world;
