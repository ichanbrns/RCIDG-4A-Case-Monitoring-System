// Stable codes from page 1 of the CIDG case folder table of contents.
const folderContents = (() => {
  const groups = [
    ['Reports', [
      ['1', 'Spot Report'],
      ['2', 'Progress Report'],
      ['3', 'Investigation Report'],
      ['4', 'Other Reports as appropriate with attachments']
    ]],
    ['Complaint and sworn statements', [
      ['A', 'Complaint Sheet or Authority from the COP/Provincial Directors/CPNP/SILG to Investigate (If any)'],
      ['B', 'Sworn Statement of the Complainant(s)'],
      ['C', 'Sworn Statement of the Witness(es)'],
      ['D', 'Sworn Statement of the Suspect(s) if available']
    ]],
    ['Documentary evidence', [
      ['E', 'Documentary Evidence'],
      ['E1', 'Transmittal/Referral'],
      ['E2', 'Affidavit of Arrest'],
      ['E3', 'Arrest Booking Sheet'],
      ['E4', 'Original Photos of Suspect/Mug Shot'],
      ['E5', 'Original Photos of Evidence'],
      ['E6', 'Physical/Medical Examination of Arrested Suspect(s)'],
      ['E7', 'Laboratory Result/Report (Autopsy, Ballistic, etc)'],
      ['E8', 'Other Documentary Evidence']
    ]],
    ['Pleadings and court orders', [
      ['F', 'Pleading, Court Orders, etc.'],
      ['F1', 'Complaint'],
      ['F2', 'Information'],
      ['F3', 'Resolution'],
      ['F4', 'Search Warrant'],
      ['F4a', 'Return of Search Warrant'],
      ['F4b', 'Certification of Orderly Search'],
      ['F4c', 'Receipt of Evidence'],
      ['F4d', 'Others'],
      ['F5', 'Memoranda'],
      ['F5a', 'Return of Warrant of Arrest'],
      ['F5b', 'Certification of Detention'],
      ['F6', 'Commitment Order'],
      ['F7', 'Motions, Petitions, Pleadings, Appeals'],
      ['F8', 'Decision']
    ]],
    ['Forms, custody records and others', [
      ['G', 'NCRS Form 1'],
      ['H', 'Incident Record Form (IRF)'],
      ['I', 'Journal (Records of Custody of Evidence)'],
      ['J', 'Receipt of Evidence Custodian Report – Evidence Custodian Officer'],
      ['K', 'Others']
    ]]
  ];
  const sections = new Map(groups.flatMap(([, entries]) => entries));
  function describe(file) {
    return sections.has(file.section) ? file.section + ' · ' + sections.get(file.section) + ' — ' + file.name : file.name;
  }
  return { groups, sections, describe };
})();
if (typeof module !== 'undefined') module.exports = folderContents;
