// Paste into https://script.google.com (New project), press Run on createForms, authorise, then read the links in View > Logs.
function createForms() {
  const intro = 'Anonymous, takes 1 minute. Please do not enter personal health details.';
  const scale = (f, title, lo, hi) => f.addScaleItem().setTitle(title).setBounds(1, 5).setLabels(lo, hi).setRequired(true);
  const nps = (f) => f.addScaleItem().setTitle('How likely are you to recommend it to a friend or family member?').setBounds(0, 10).setLabels('Not likely', 'Very likely').setRequired(true);
  const setup = (title) => {
    const f = FormApp.create(title);
    f.setDescription(intro).setCollectEmail(false).setLimitOneResponsePerUser(false).setConfirmationMessage('Thank you for your feedback!');
    return f;
  };

  // Form A: normal version
  const a = setup('CureConnect Review - Standard Version');
  scale(a, 'How easy was it to find the medicine you wanted?', 'Very hard', 'Very easy');
  scale(a, 'How much did you trust the stock information shown?', 'Not at all', 'Completely');
  scale(a, 'How satisfied are you with CureConnect overall?', 'Very unhappy', 'Very happy');
  a.addParagraphTextItem().setTitle('What did you like most?');
  a.addParagraphTextItem().setTitle('What should we improve?');
  nps(a);

  // Form B: AI Lab version
  const feats = ['Medicine SOS', 'Availability Radar (map)', 'Medicine Mission', 'Family Centre', 'Shortage Insights', 'Medicine Trust Passport'];
  const b = setup('CureConnect Review - AI Lab (New Features)');
  scale(b, 'How easy was it to find the medicine you wanted?', 'Very hard', 'Very easy');
  scale(b, 'How much did you trust the stock information shown?', 'Not at all', 'Completely');
  b.addCheckboxItem().setTitle('Which features did you try?').setChoiceValues(feats.concat(['None of these'])).setRequired(true);
  b.addListItem().setTitle('Which feature was most useful to you?').setChoiceValues(feats.concat(['None'])).setRequired(true);
  b.addMultipleChoiceItem().setTitle('Did the green / yellow / red availability colours and "last verified" times help you decide where to go?').setChoiceValues(['Yes', 'Somewhat', 'No', "I didn't use the map"]).setRequired(true);
  scale(b, 'How satisfied are you with the new version overall?', 'Very unhappy', 'Very happy');
  b.addParagraphTextItem().setTitle('What was confusing or did not work?');
  nps(b);

  Logger.log('FORM A (standard) fill-in link: ' + a.getPublishedUrl());
  Logger.log('FORM A edit link: ' + a.getEditUrl());
  Logger.log('FORM B (AI Lab) fill-in link: ' + b.getPublishedUrl());
  Logger.log('FORM B edit link: ' + b.getEditUrl());
}
