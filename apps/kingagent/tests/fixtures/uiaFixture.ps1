# Harmless test window for the live UI Automation tests: a text box, a button that
# changes a label, and a password box (which automation must refuse). Closes itself.
Add-Type -AssemblyName System.Windows.Forms
$f = New-Object System.Windows.Forms.Form
$f.Text = 'KingAgent UIA Test Fixture'
$f.Width = 420; $f.Height = 260; $f.StartPosition = 'CenterScreen'; $f.TopMost = $true; $f.WindowState = 'Normal'; $f.Add_Shown({ $f.Activate() })
$box = New-Object System.Windows.Forms.TextBox; $box.Name = 'note'; $box.AccessibleName = 'Note'; $box.Left = 20; $box.Top = 20; $box.Width = 360
$btn = New-Object System.Windows.Forms.Button; $btn.Text = 'Mark done'; $btn.Left = 20; $btn.Top = 60; $btn.Width = 120
$lbl = New-Object System.Windows.Forms.Label; $lbl.Text = 'pending'; $lbl.AccessibleName = 'State'; $lbl.Left = 160; $lbl.Top = 65; $lbl.Width = 200
$pw = New-Object System.Windows.Forms.TextBox; $pw.AccessibleName = 'Secret'; $pw.UseSystemPasswordChar = $true; $pw.Left = 20; $pw.Top = 110; $pw.Width = 200
$btn.Add_Click({ $lbl.Text = 'done' })
$f.Controls.AddRange(@($box, $btn, $lbl, $pw))
$t = New-Object System.Windows.Forms.Timer; $t.Interval = 180000; $t.Add_Tick({ $f.Close() }); $t.Start()
[void]$f.ShowDialog()
