export async function chooseConfirmation(page, action = 'confirm') {
  const dialog = page.getByRole('alertdialog')
  await dialog.getByRole('button').and(dialog.locator(`[data-confirm-action="${action}"]`)).click()
  await dialog.waitFor({ state: 'hidden' })
}
