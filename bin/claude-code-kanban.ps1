# Beside the .cmd because cmd cuts an argument at a line break.
if ($MyInvocation.ExpectingInput) { $input | node "$PSScriptRoot/../server.js" $args }
else { node "$PSScriptRoot/../server.js" $args }
exit $LASTEXITCODE
