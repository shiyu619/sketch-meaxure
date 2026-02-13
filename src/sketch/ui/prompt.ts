function makeTextField(defaultValue?: string) {
  const field = NSTextField.alloc().initWithFrame(NSMakeRect(0, 0, 300, 24));
  field.setStringValue(defaultValue || "");
  return field;
}

function makeSecureField(defaultValue?: string) {
  const field = NSSecureTextField.alloc().initWithFrame(NSMakeRect(0, 0, 300, 24));
  field.setStringValue(defaultValue || "");
  return field;
}

function runPrompt(title: string, prompt: string, defaultValue: string, secure: boolean): string {
  const alert = NSAlert.alloc().init();
  alert.setMessageText(title || "Input");
  alert.setInformativeText(prompt || "");
  alert.addButtonWithTitle("OK");
  alert.addButtonWithTitle("Cancel");

  const field = secure ? makeSecureField(defaultValue) : makeTextField(defaultValue);
  alert.setAccessoryView(field);

  const response = alert.runModal();
  if (response !== NSAlertDefaultReturn) {
    return null;
  }
  return field.stringValue().toString();
}

export function prompt(title: string, promptText: string, defaultValue?: string): string {
  return runPrompt(title, promptText, defaultValue || "", false);
}

export function promptSecure(title: string, promptText: string, defaultValue?: string): string {
  return runPrompt(title, promptText, defaultValue || "", true);
}
