Add-Type -AssemblyName System.Speech
$data = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd())) | ConvertFrom-Json
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = @($synth.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq $data.locale })
    if (!$voices.Count) { throw 'Missing language voice' }
    $selected = $voices | Where-Object { $_.VoiceInfo.Name -eq $data.voice } | Select-Object -First 1
    if (!$selected) { $selected = $voices[0] }
    $synth.SelectVoice($selected.VoiceInfo.Name)
    $synth.Rate = [Math]::Round([Math]::Log([double]$data.rate, 2) * 5)
    [Console]::Out.WriteLine('READY')
    [Console]::Out.Flush()
    $synth.Speak([string]$data.text)
} finally { $synth.Dispose() }
