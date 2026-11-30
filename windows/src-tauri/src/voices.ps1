Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $voices = @(foreach ($item in $synth.GetInstalledVoices()) {
        $v = $item.VoiceInfo
        if ($item.Enabled -and $v.Culture.Name -in @('ja-JP', 'en-US', 'en-GB')) {
            @{ id = $v.Name; name = $v.Name; locale = $v.Culture.Name }
        }
    })
    ConvertTo-Json -InputObject $voices -Compress
} finally { $synth.Dispose() }
