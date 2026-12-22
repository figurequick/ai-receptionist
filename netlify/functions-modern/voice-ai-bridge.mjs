import { withLambda } from '@netlify/aws-lambda-compat';
import legacy from '../functions/voice-ai-bridge.js';

export default withLambda(legacy.handler);
