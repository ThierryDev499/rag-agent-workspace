export const sourceSentences = [
  "The release checklist [7] requires an operator to confirm the rollback plan before deploying.",
  "Release evidence [1] records the incident owner and rollback triggers before the change.",
];

export const referenceDocument = {
  id: "literal-reference-checklist",
  title: "Release checklist references",
  filename: "release-references.md",
  text: "# Release checklist references\n\n" + sourceSentences.join("\n\n"),
};

export const referenceQuestion = "What does the release checklist require before deploying, and what does release evidence record?";

export const referenceUpload = {
  filename: referenceDocument.filename,
  title: referenceDocument.title,
  text: referenceDocument.text,
};
