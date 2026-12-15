# Phase 3 Security Report

Baseline main 8208e43. No REA changes, no version change (0.3.4). Windows/packaged app NOT VERIFIED locally; Windows CI is the deciding check.

Tested: PathGuard escape blocked; original unchanged before approval; rejected edit not promoted; rollback restores original; corrupt file validation fails honestly; document-embedded instruction flagged as data, never obeyed; parent ceiling deny overrides; promotion always_ask; temp working copies cleaned. Size limit 25MB. No arbitrary command execution, macros, embedded active content, or external uploads in writers. Capability metadata cannot elevate permissions (existing gateway).
