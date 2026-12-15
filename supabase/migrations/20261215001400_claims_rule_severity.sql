-- Align the draft CLAIMS.EVIDENCE rule with docs/compliance/regulatory-risks.md §2 (approved
-- direction): missing proof of claimed effects is a WARNING, not a blocking item. The rules remain
-- drafts until a qualified regulatory reviewer approves them (D13).
update public.regulatory_rules r
   set severity = 'warning'
  from public.regulatory_profiles p
 where r.profile_id = p.id and p.status = 'draft' and p.version = 1 and r.code = 'CLAIMS.EVIDENCE';
