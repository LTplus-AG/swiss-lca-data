import { NextResponse } from "next/server";

const validApiKeys = process.env.API_KEYS?.split(",") || [];

export function validateApiKey(req: Request) { 
  // Check x-api-key header
  const apiKey = req.headers.get("x-api-key");
  
  // Check Authorization Bearer token
  const authHeader = req.headers.get("authorization");
  
  const bearerToken = authHeader?.startsWith("Bearer ") 
    ? authHeader.substring(7) // Remove "Bearer " prefix
    : null;
    
  // Validate either apiKey or bearerToken
  const isValidKey = (key: string | null) => key && validApiKeys.includes(key);
  
  if (!isValidKey(apiKey) && !isValidKey(bearerToken)) {
    return new NextResponse(
      JSON.stringify({ error: "Invalid API key" }),
      { 
        status: 403,
        headers: {
          'Content-Type': 'application/json'
        }
      }
    );
  }

  return NextResponse.next();
}
