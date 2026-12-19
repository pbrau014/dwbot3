// Standalone historical reconciliation tests need the old metadata contract.
// Use only synthetic, in-test rows. No artifact is opened and this adapter
// never ships in the organizer or Reader.
export function legacyEvidenceFixture(opened) {
  const oldSnapshot = opened.repositories.submissionEvidence;
  return {...opened, repositories:{...opened.repositories,submissionEvidence:{
    ...oldSnapshot,
    load({submissionId}) {
      const current=oldSnapshot.load({submissionId});
      const synthetic=opened.db.prepare(`SELECT evidence_id,evidence_type,deletion_state,content_sha256
        FROM evidence_records WHERE submission_id=? AND evidence_type='participant_python_log'`).all(submissionId);
      return {...current,evidence:[...(current?.evidence||[]),...synthetic]};
    },
  }}};
}
