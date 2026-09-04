$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'EditorLM - encrypted signing-key backup'
$form.ClientSize = New-Object System.Drawing.Size(530, 260)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false
$form.MinimizeBox = $false
$form.TopMost = $true
$form.ShowInTaskbar = $true
$label = New-Object System.Windows.Forms.Label
$label.Text = "Choose a strong backup password (at least 16 characters).`nStore it in your password manager, not beside the backup.`nIt is entered locally and is never sent to chat."
$label.SetBounds(20, 18, 490, 65)
$form.Controls.Add($label)
$first = New-Object System.Windows.Forms.TextBox
$first.UseSystemPasswordChar = $true
$first.SetBounds(20, 90, 490, 25)
$form.Controls.Add($first)
$repeatLabel = New-Object System.Windows.Forms.Label
$repeatLabel.Text = 'Repeat the password:'
$repeatLabel.SetBounds(20, 123, 490, 20)
$form.Controls.Add($repeatLabel)
$second = New-Object System.Windows.Forms.TextBox
$second.UseSystemPasswordChar = $true
$second.SetBounds(20, 148, 490, 25)
$form.Controls.Add($second)
$ok = New-Object System.Windows.Forms.Button
$ok.Text = 'Create backup'
$ok.SetBounds(280, 205, 115, 30)
$ok.Add_Click({
  if ($first.Text.Length -lt 16 -or $first.Text -cne $second.Text) {
    [System.Windows.Forms.MessageBox]::Show('Use at least 16 characters and enter the same password twice.', 'Check password') | Out-Null
    return
  }
  $form.DialogResult = [System.Windows.Forms.DialogResult]::OK
  $form.Close()
})
$form.Controls.Add($ok)
$cancel = New-Object System.Windows.Forms.Button
$cancel.Text = 'Cancel'
$cancel.SetBounds(405, 205, 105, 30)
$cancel.DialogResult = [System.Windows.Forms.DialogResult]::Cancel
$form.Controls.Add($cancel)
$form.AcceptButton = $ok
$form.CancelButton = $cancel
try {
  if ($form.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 2 }
  # This stream is consumed only by the parent Node process, never a tool log.
  [Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($first.Text)))
} finally {
  $first.Clear()
  $second.Clear()
  $form.Dispose()
}
