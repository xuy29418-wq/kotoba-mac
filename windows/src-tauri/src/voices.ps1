$locales = @('ja-JP', 'en-US', 'en-GB')
$oneCoreError = $null
$voices = @(
    try {
        $type = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
        foreach ($v in $type::AllVoices) {
            if ($v.Language -in $locales) {
                @{ id = $v.Id; name = $v.DisplayName; locale = $v.Language }
            }
        }
    } catch { $oneCoreError = $_.Exception.Message }

    try {
        Add-Type -AssemblyName System.Speech
        $sapi = New-Object System.Speech.Synthesis.SpeechSynthesizer
        try {
            foreach ($item in $sapi.GetInstalledVoices()) {
                $v = $item.VoiceInfo
                if ($item.Enabled -and $v.Culture.Name -in $locales) {
                    @{ id = $v.Name; name = $v.Name; locale = $v.Culture.Name }
                }
            }
        } finally { $sapi.Dispose() }
    } catch {
        if ($oneCoreError) { throw "OneCore: $oneCoreError / SAPI 5: $($_.Exception.Message)" }
    }
)
ConvertTo-Json -InputObject $voices -Compress
